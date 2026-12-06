// 浏览器端到端（零依赖）：用本机 Chrome / Edge 的无头模式，经 Chrome DevTools Protocol 驱动真实页面。
//
//   node scripts/e2e.mjs                 # 服务端模式 + 单文件模式
//   node scripts/e2e.mjs --only server   # 只跑一种模式（server / single）
//   CHROME_PATH=... node scripts/e2e.mjs # 指定浏览器
//
// 单文件模式使用根目录的 index.html，请先 `npm run build`。浏览器以 --host-resolver-rules 屏蔽外网，
// 公共 MQTT broker 连不上，单文件版退回"本机开房"。跨网云模式的协议由 test/cloud-bridge.test.mjs 覆盖，这里不跑。
//
// 检查项（任一失败即退出码 1）：页面没有未捕获的脚本错误；请求 URL 里没有玩家令牌；主流程（建房 → 入座 →
// 说书人发身份 → 夜间行动与裁定 → 白天）能走通；房主在场时看不到"接管房主"；夜里看不到别人的"行动中/已闭眼"；
// 中途加入要房主批准；单文件版本机开房、两个标签页同房、?dev=1 时预设房间号生效并提示、默认不生效。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAppServer } from '../server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d = null) => {
  const i = process.argv.indexOf(`--${k}`);
  return i === -1 ? d : process.argv[i + 1];
};
const ONLY = arg('only');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${!ok && detail ? `：${detail}` : ''}`);
  return Boolean(ok);
};

function findBrowser() {
  const env = process.env.CHROME_PATH;
  const cands = env ? [env] : process.platform === 'win32'
    ? [`${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  return cands.find(p => p && fs.existsSync(p)) || null;
}

// ───────────────────────── 极简 CDP 客户端 ─────────────────────────

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener('message', e => {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString());
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(`${p.method}: ${m.error.message}`));
        else p.resolve(m.result);
      } else for (const l of this.listeners) l(m);
    });
  }
  send(method, params = {}, sessionId = undefined) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }
}

async function launch() {
  const exe = findBrowser();
  if (!exe) throw new Error('没有找到 Chrome / Edge，请设置 CHROME_PATH');
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-e2e-chrome-'));
  const proc = spawn(exe, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${userDir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--mute-audio',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1', 'about:blank'
  ], { stdio: 'ignore' });
  const portFile = path.join(userDir, 'DevToolsActivePort');
  for (let t = 0; t < 150 && !fs.existsSync(portFile); t++) await sleep(100);
  if (!fs.existsSync(portFile)) throw new Error('浏览器没有打开调试端口');
  const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
  const cdp = new Cdp(ws);
  return {
    cdp,
    exe,
    async close() {
      try { await cdp.send('Browser.close'); } catch {}
      ws.close();
      await sleep(300);
      try { proc.kill(); } catch {}
      try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
    }
  };
}

async function newContext(cdp) {
  return (await cdp.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId;
}

async function openPage(cdp, browserContextId, name) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = { name, sessionId, errors: [], urls: [], loads: 0 };
  cdp.listeners.add(m => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') page.errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '未知异常');
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') page.errors.push(m.params.args.map(a => a.value ?? a.description ?? '').join(' '));
    if (m.method === 'Network.requestWillBeSent') page.urls.push(m.params.request.url);
    if (m.method === 'Page.loadEventFired') page.loads++;
  });
  const send = (method, params) => cdp.send(method, params, sessionId);
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  page.eval = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${name} 执行出错：${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  };
  page.goto = async url => {
    const before = page.loads;
    await send('Page.navigate', { url });
    for (let t = 0; t < 200 && page.loads === before; t++) await sleep(50);
    await page.waitFor(`!!document.getElementById('createRoomBtn')`, '页面加载');
  };
  page.waitFor = async (expr, label, ms = 10000) => {
    const t0 = Date.now();
    let last;
    while (Date.now() - t0 < ms) {
      try { last = await page.eval(expr); if (last) return last; } catch (e) { last = e.message; }
      await sleep(80);
    }
    throw new Error(`${name} 等待超时：${label}（最后结果 ${JSON.stringify(last)}）`);
  };
  page.click = sel => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('找不到 ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
  page.setValue = (sel, v) => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  page.text = sel => page.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent || ''`);
  page.visible = sel => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && getComputedStyle(el).display !== 'none'; })()`);
  page.token = () => page.eval(`sessionStorage.getItem('mt-token') || ''`);
  page.mySeat = async () => {
    const m = (await page.text('#mySeatDisplay')).match(/(\d+) 号玩家位/);
    return m ? Number(m[1]) - 1 : -1;
  };
  return page;
}

/** 按页面上的提示完成夜间行动：需要选人就点选不是自己的座位，然后提交。 */
async function doNight(page) {
  const btn = await page.text('#advance');
  if (!/提交行动|确认闭眼/.test(btn)) return false;
  const m = btn.match(/提交行动 \((\d+)\/(\d+)\)/);
  if (m) {
    const n = Number(m[2]);
    const me = await page.mySeat();
    const count = await page.eval(`document.querySelectorAll('[data-seat]').length`);
    let picked = 0;
    for (let i = 0; i < count && picked < n; i++) {
      if (i === me) continue;
      await page.click(`[data-seat="${i}"]`);
      picked++;
    }
    await page.waitFor(`!document.getElementById('advance').disabled`, '选满夜间目标');
  }
  await page.click('#advance');
  return true;
}

const phaseIs = (page, word) => page.waitFor(`(document.getElementById('phaseBadge')?.textContent || '').includes(${JSON.stringify(word)})`, `阶段：${word}`, 15000);

async function tokensNotInUrls(pages) {
  for (const p of pages) {
    const t = await p.token();
    const leaked = t ? p.urls.filter(u => u.includes(t)) : [];
    check(`${p.name}：请求 URL 里没有玩家令牌（共 ${p.urls.length} 个请求）`, t && !leaked.length, leaked[0] || (t ? '' : '读不到令牌'));
  }
}

// ───────────────────────── 服务端模式 ─────────────────────────

async function serverMode(cdp) {
  console.log('\n服务端模式');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-e2e-data-'));
  const app = await createAppServer({
    port: 0, host: '127.0.0.1', dataDir, quiet: true, cloudBridge: false, nightMinMs: 0, enablePresets: false, adminToken: '',
    llm: { enabled: false }
  });
  const base = `http://127.0.0.1:${app.port}`;
  const pages = [];
  try {
    const health = await (await fetch(`${base}/health`)).json();
    check('不设环境变量时云桥关闭', health.ok && health.cloudBridge === false, JSON.stringify(health));

    const host = await openPage(cdp, await newContext(cdp), '房主');
    pages.push(host);
    await host.goto(`${base}/`);
    await host.setValue('#playerName', '房主');
    await host.setValue('#createSeatCountSelect', '7');
    await host.click('#createRoomBtn');
    const code = (await host.waitFor(`(document.getElementById('roomCodeDisplay')?.textContent || '').trim().match(/^[A-Z0-9]{6}$/)?.[0]`, '建房')).trim();
    check(`建房成功（${code}）`, /^[A-Z0-9]{6}$/.test(code));

    const p2 = await openPage(cdp, await newContext(cdp), '玩家二');
    const p4 = await openPage(cdp, await newContext(cdp), '玩家四');
    pages.push(p2, p4);
    for (const [p, nm] of [[p2, '玩家二'], [p4, '玩家四']]) {
      await p.goto(`${base}/`);
      await p.setValue('#playerName', nm);
      await p.setValue('#roomCodeInput', code);
      await p.click('#joinRoomBtn');
      await p.waitFor(`/号玩家位/.test(document.getElementById('mySeatDisplay')?.textContent || '')`, '入座');
    }
    check('两名玩家入座', (await p2.mySeat()) > 0 && (await p4.mySeat()) > 0);

    await host.click('#storytellerBtn');
    await host.waitFor(`(document.getElementById('mySeatDisplay')?.textContent || '').includes('说书人席')`, '房主入座说书人席');
    await p2.waitFor(`(document.getElementById('storytellerDisplay')?.textContent || '').includes('房主')`, '玩家看到说书人入座');
    check('房主在场时，玩家看不到"接管房主"', !(await p2.visible('#claimHostBtn')));

    await host.click('#start');
    await host.waitFor(`!!document.querySelector('[data-st-setup-op="confirm"]')`, '发身份控制台');
    check('说书人看到发身份控制台（AI 方案与胜率评估）', (await host.text('#stConsole')).includes('配板强度评估'));
    await host.click('[data-st-setup-op="confirm"]');
    await phaseIs(p2, '暗夜');
    check('确认发牌后进入首夜', true);
    const roleShown = await p2.text('#identityBody');
    check('玩家看到自己的身份', /阵营/.test(roleShown), roleShown.slice(0, 60));

    const othersStatus = await p2.eval(`(() => { const mine = document.querySelector('.seat.me'); return [...document.querySelectorAll('.seat')].filter(s => s !== mine && /行动中|已闭眼/.test(s.querySelector('.seattag')?.textContent || '')).length; })()`);
    check('夜里看不到别人的"行动中/已闭眼"', othersStatus === 0, `看到 ${othersStatus} 个`);
    const stSees = await host.eval(`[...document.querySelectorAll('.seat .seattag')].filter(t => /行动中|已闭眼/.test(t.textContent)).length`);
    check('对照：说书人能看到每名真人的夜间状态', stSees >= 2, `看到 ${stSees} 个`);

    await doNight(p2);
    await doNight(p4);
    for (let t = 0; t < 40; t++) {
      if ((await host.text('#phaseBadge')).includes('白天')) break;
      if (await host.eval(`!!document.querySelector('[data-st-decide="ai"]')`)) {
        await host.click('[data-st-decide="ai"]');
        await sleep(250);
        continue;
      }
      await sleep(200);
    }
    await phaseIs(p2, '白天');
    check('说书人逐条裁定后天亮', true);
    const logs = await p2.text('#logs');
    check('黎明后玩家日志里有天亮公告', logs.includes('黎明'));

    const late = await openPage(cdp, await newContext(cdp), '迟到者');
    pages.push(late);
    await late.goto(`${base}/?room=${code}`);
    await late.waitFor(`(document.getElementById('roomNotice')?.textContent || '').includes('申请接管')`, '迟到者等待批准');
    check('中途加入不会自动入座，需要房主批准', (await late.mySeat()) === -1);
    await host.waitFor(`!!document.querySelector('[data-join-approve]')`, '房主看到接管申请');
    const seatOpt = await host.eval(`document.querySelector('[data-join-seat] option[value]:not([value=""])')?.value`);
    const id = await host.eval(`document.querySelector('[data-join-approve]').dataset.joinApprove`);
    await host.setValue(`[data-join-seat="${id}"]`, seatOpt);
    await host.click(`[data-join-approve="${id}"]`);
    await late.waitFor(`/号玩家位/.test(document.getElementById('mySeatDisplay')?.textContent || '')`, '批准后入座');
    check('房主批准后迟到者接管 AI 座位', (await late.mySeat()) === Number(seatOpt));

    await tokensNotInUrls(pages);
  } finally {
    for (const p of pages) check(`${p.name}：没有未捕获的脚本错误`, !p.errors.length, p.errors.slice(0, 2).join(' | '));
    await app.close();
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
}

// ───────────────────────── 单文件模式 ─────────────────────────

function portBusy(port) {
  return new Promise(resolve => {
    const s = net.connect({ port, host: '127.0.0.1' }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(500, () => { s.destroy(); resolve(false); });
  });
}

async function singleMode(cdp) {
  console.log('\n单文件模式');
  const file = path.join(ROOT, 'index.html');
  const newest = ['core.mjs', 'knowledge.mjs', 'storyteller.mjs', 'engine.mjs', 'cloud.mjs', 'dist/app.js', 'dist/index.html', 'dist/style.css']
    .map(f => fs.statSync(path.join(ROOT, f)).mtimeMs).reduce((a, b) => Math.max(a, b), 0);
  if (fs.statSync(file).mtimeMs < newest) console.log('  ⚠ index.html 比源文件旧，请先运行 npm run build');
  if (await portBusy(3000)) {
    console.log('  ⚠ 本机 3000 端口有服务在运行，单文件版会连到它，跳过单文件模式');
    return;
  }
  const url = pathToFileURL(file).href;
  const pages = [];
  try {
    const ctx = await newContext(cdp);
    const a = await openPage(cdp, ctx, '单文件·房主');
    pages.push(a);
    await a.goto(url);
    await a.setValue('#playerName', '甲');
    await a.setValue('#createSeatCountSelect', '6');
    await a.click('#createRoomBtn');
    const code = (await a.waitFor(`(document.getElementById('roomCodeDisplay')?.textContent || '').trim().match(/^[A-Z0-9]{6}$/)?.[0]`, '本机开房')).trim();
    check(`无服务端、连不上公共 MQTT 时本机开房（${code}）`, Boolean(code));

    const b = await openPage(cdp, ctx, '单文件·第二个标签页');
    pages.push(b);
    await b.goto(`${url}?room=${code}`);
    await b.waitFor(`/号玩家位/.test(document.getElementById('mySeatDisplay')?.textContent || '')`, '同一浏览器的另一个标签页入座');
    check('同一浏览器的第二个标签页能加入本机房间', (await b.mySeat()) > 0);
    await a.waitFor(`(document.getElementById('humanCountDisplay')?.textContent || '').startsWith('2 真人')`, '房主看到第二名真人');
    await a.click('#start');
    await phaseIs(a, '暗夜');
    await phaseIs(b, '暗夜');
    await doNight(a);
    await doNight(b);
    await phaseIs(a, '白天');
    await phaseIs(b, '白天');
    check('AI 说书人结算首夜，两边都进入白天', true);

    const dev = await openPage(cdp, await newContext(cdp), '单文件·?dev=1');
    pages.push(dev);
    await dev.goto(`${url}?dev=1`);
    await dev.setValue('#customCodeInput', 'IMP001');
    await dev.click('#soloStartBtn');
    await phaseIs(dev, '暗夜');
    const devNotice = await dev.text('#roomNotice');
    const devRole = await dev.text('#identityBody');
    check('?dev=1 时预设房间号生效并提示', devNotice.includes('测试预设局') && devRole.includes('小恶魔'), `${devNotice.slice(0, 30)} / ${devRole.slice(0, 20)}`);

    const plain = await openPage(cdp, await newContext(cdp), '单文件·默认');
    pages.push(plain);
    await plain.goto(url);
    await plain.setValue('#customCodeInput', 'IMP001');
    await plain.click('#soloStartBtn');
    await phaseIs(plain, '暗夜');
    check('默认不启用预设房间号', !(await plain.text('#roomNotice')).includes('测试预设局'));
  } finally {
    for (const p of pages) check(`${p.name}：没有未捕获的脚本错误`, !p.errors.length, p.errors.slice(0, 2).join(' | '));
  }
}

// ───────────────────────── 入口 ─────────────────────────

const browser = await launch();
console.log(`浏览器：${browser.exe}`);
try {
  if (!ONLY || ONLY === 'server') await serverMode(browser.cdp).catch(e => check('服务端模式走完', false, e.message));
  if (!ONLY || ONLY === 'single') await singleMode(browser.cdp).catch(e => check('单文件模式走完', false, e.message));
} finally {
  await browser.close();
}
const bad = results.filter(r => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 项通过`);
process.exit(bad.length ? 1 : 0);
