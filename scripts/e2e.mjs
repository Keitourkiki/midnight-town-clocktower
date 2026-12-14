// 浏览器端到端（零依赖，需要 Node 22+ 的全局 WebSocket）：用本机 Chrome / Edge 的无头模式，经 Chrome DevTools Protocol 驱动真实页面。
//
//   node scripts/e2e.mjs                       # 服务端、梦殒春宵、单文件、跨网云四种模式
//   node scripts/e2e.mjs --only server,cloud   # 只跑其中几种（server / snv / bmr / single / cloud）
//   node scripts/e2e.mjs --record-ui           # 重新录制服务端模式的界面文字快照（test/golden/ui-v1.json）
//   CHROME_PATH=... node scripts/e2e.mjs       # 指定浏览器
//
// 浏览器以 --host-resolver-rules 屏蔽外网。跨网云模式在页面加载前注入一段脚本，把公共 MQTT broker 的地址
// 改写到进程内的迷你 broker，页面本身的代码不变。单文件模式与跨网云模式使用根目录的 index.html，与源文件不一致时直接失败。
//
// 服务端模式里服务端的随机流带种子，房间号、身份、AI 裁定都固定，所以可以对关键界面的文字做快照比较：
// v2 的 P1 会把前端改成由"选择规格"驱动，快照保证玩家看到的文字和按钮不变。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAppServer } from '../server.mjs';
import { setRandomStreams, seededRandom } from '../core.mjs';
import { MqttRoomBus, cloudTopics, ensureCloudKeys, signCloudPayload, openCommand } from '../cloud.mjs';
import { staleOutputs } from './build.mjs';
import { miniBroker } from './lib/mini-broker.mjs';

if (typeof WebSocket !== 'function') {
  console.error('端到端脚本需要 Node 22+（内置 WebSocket）');
  process.exit(2);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_FILE = path.join(ROOT, 'test', 'golden', 'ui-v1.json');
const MODES = ['server', 'snv', 'bmr', 'single', 'cloud'];
const arg = (k, d = null) => {
  const i = process.argv.indexOf(`--${k}`);
  return i === -1 ? d : process.argv[i + 1];
};
const ONLY = arg('only') ? arg('only').split(',') : MODES;
const unknown = ONLY.filter(m => !MODES.includes(m));
if (unknown.length) {
  console.error(`未知的模式：${unknown.join('、')}（可选 ${MODES.join(' / ')}）`);
  process.exit(2);
}
const RECORD_UI = process.argv.includes('--record-ui');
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
    this.closed = false;
    ws.addEventListener('message', e => {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString());
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.error) p.reject(new Error(`${p.method}: ${m.error.message}`));
        else p.resolve(m.result);
      } else for (const l of this.listeners) l(m);
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('浏览器调试连接已断开')); }
      this.pending.clear();
    });
  }
  send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
    if (this.closed) return Promise.reject(new Error('浏览器调试连接已断开'));
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} 超时`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, method, timer });
    });
  }
}

/** 启动无头浏览器并连上调试端口。CI 的机器偶尔启动很慢（15 秒内没开出端口），所以每次最多等 30 秒，失败时换一个用户目录重试一次。 */
async function launch() {
  const attempts = 2;
  for (let k = 1; ; k++) {
    try {
      return await launchOnce({ waitMs: 30000 });
    } catch (e) {
      if (k >= attempts) throw e;
      console.log(`  （第 ${k} 次启动浏览器失败：${e.message}，重试）`);
    }
  }
}

async function launchOnce({ waitMs }) {
  const exe = findBrowser();
  if (!exe) throw new Error('没有找到 Chrome / Edge，请设置 CHROME_PATH');
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-e2e-chrome-'));
  const proc = spawn(exe, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${userDir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--mute-audio',
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let exited = null, spawnError = null, stderr = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
  proc.once('error', e => { spawnError = e; });
  proc.once('exit', code => { exited = code ?? 'signal'; });
  const cleanup = async () => {
    try { proc.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
  };
  try {
    const portFile = path.join(userDir, 'DevToolsActivePort');
    // 不在进程退出时提前放弃：有的平台上启动器进程会先退出、由子进程打开端口。退出码只用来写进错误信息。
    for (let t = 0; t < waitMs / 100 && !spawnError && !fs.existsSync(portFile); t++) await sleep(100);
    if (spawnError) throw spawnError;
    if (!fs.existsSync(portFile)) throw new Error(`浏览器 ${waitMs / 1000} 秒内没有打开调试端口${exited != null ? `（浏览器进程已退出：${exited}）` : ''}`);
    const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
    await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', () => fail(new Error('连不上浏览器调试端口')), { once: true }); });
    const cdp = new Cdp(ws);
    return {
      cdp, exe,
      async close() {
        try { await cdp.send('Browser.close', {}, undefined, 3000); } catch {}
        ws.close();
        await cleanup();
      }
    };
  } catch (e) {
    await cleanup();
    if (stderr.trim()) e.message += `\n浏览器标准错误末尾：\n${stderr.trim()}`;
    throw e;
  }
}

const newContext = async cdp => (await cdp.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId;

// 这些请求失败是预期的：探测服务端是否存在、被屏蔽的公共 broker、图标。
const EXPECTED_FAIL = [/\/api\/health$/, /^https?:\/\/localhost:3000\//, /emqx\.io/, /favicon\.ico$/];

// 每个页面都记录被内容安全策略拦下的请求与脚本，并作为脚本错误报告（window.__cspProbe 为真时只记录，供主动探测用）。
const CSP_WATCH = `(() => {
  window.__csp = [];
  document.addEventListener('securitypolicyviolation', e => {
    const v = e.effectiveDirective + ' ' + (e.blockedURI || 'inline');
    window.__csp.push(v);
    if (!window.__cspProbe) console.error('CSP 拦截：' + v);
  });
})();`;

async function openPage(cdp, browserContextId, name, { initScript = null } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = { name, sessionId, errors: [], urls: [], loads: 0 };
  const reqUrl = new Map();
  cdp.listeners.add(m => {
    if (m.sessionId !== sessionId) return;
    const p = m.params || {};
    if (m.method === 'Runtime.exceptionThrown') page.errors.push(`未捕获异常：${p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '?'}`);
    else if (m.method === 'Runtime.consoleAPICalled' && p.type === 'error') page.errors.push(`console.error：${p.args.map(a => a.value ?? a.description ?? '').join(' ')}`);
    else if (m.method === 'Network.requestWillBeSent') { page.urls.push(p.request.url); reqUrl.set(p.requestId, p.request.url); }
    else if (m.method === 'Network.webSocketCreated') page.urls.push(p.url);
    else if (m.method === 'Network.loadingFailed') {
      const u = reqUrl.get(p.requestId) || '?';
      if (!p.canceled && !EXPECTED_FAIL.some(re => re.test(u))) page.errors.push(`资源加载失败：${u}（${p.errorText}）`);
    } else if (m.method === 'Network.responseReceived' && p.response.status >= 400 && !EXPECTED_FAIL.some(re => re.test(p.response.url))) {
      page.errors.push(`HTTP ${p.response.status}：${p.response.url}`);
    } else if (m.method === 'Page.loadEventFired') page.loads++;
    else if (m.method === 'Page.javascriptDialogOpening') cdp.send('Page.handleJavaScriptDialog', { accept: true }, sessionId).catch(() => {});
  });
  const send = (method, params) => cdp.send(method, params, sessionId);
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: CSP_WATCH });
  if (initScript) await send('Page.addScriptToEvaluateOnNewDocument', { source: initScript });
  page.eval = async expr => {
    // 页面带严格的 script-src（单文件版的 <meta> CSP）：测试驱动的表达式本身不受它限制。
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.exceptionDetails) throw new Error(`${name} 执行出错：${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  };
  page.waitFor = async (expr, label, ms = 12000) => {
    const t0 = Date.now();
    let last;
    while (Date.now() - t0 < ms) {
      try { last = await page.eval(expr); if (last) return last; } catch (e) { last = e.message; }
      await sleep(80);
    }
    throw new Error(`${name} 等待超时：${label}（最后结果 ${JSON.stringify(last)}）`);
  };
  page.goto = async url => {
    const before = page.loads;
    await send('Page.navigate', { url });
    for (let t = 0; t < 200 && page.loads === before; t++) await sleep(50);
    if (page.loads === before) throw new Error(`${name} 页面没有加载完：${url}`);
    // 圆桌座位由脚本渲染：脚本没加载成功时这里会超时（静态 HTML 里没有 .seat）。
    await page.waitFor(`document.querySelectorAll('#seats .seat').length > 0`, '前端脚本完成首次渲染');
  };
  page.click = sel => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('找不到 ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
  page.setValue = (sel, v) => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('找不到 ' + ${JSON.stringify(sel)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  page.text = sel => page.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent || ''`);
  page.exists = sel => page.eval(`!!document.querySelector(${JSON.stringify(sel)})`);
  page.visible = sel => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? getComputedStyle(el).display !== 'none' : null; })()`);
  page.token = () => page.eval(`sessionStorage.getItem('mt-token') || ''`);
  page.phase = () => page.text('#phaseBadge');
  page.mySeat = async () => {
    const m = (await page.text('#mySeatDisplay')).match(/(\d+) 号玩家位/);
    return m ? Number(m[1]) - 1 : -1;
  };
  // 界面文字快照：只取玩家能看到的关键区域，去掉时间与房间号。等到连续两次读到的内容相同再返回。
  page.ui = async code => {
    const grab = () => page.eval(`(() => {
      const t = sel => [...document.querySelectorAll(sel)].map(e => e.textContent.replace(/\\s+/g, ' ').trim()).filter(Boolean).join(' | ');
      return { phase: t('#phaseBadge'), title: t('#actionTitle'), text: t('#actionText'), advance: t('#advance'), choices: t('#choices'),
        identity: t('#identityBody'), seats: t('#seats .seat'), notice: t('#roomNotice'), console: t('#stConsole') };
    })()`);
    let prev = JSON.stringify(await grab());
    for (let i = 0; i < 12; i++) {
      await sleep(250);
      const cur = JSON.stringify(await grab());
      if (cur === prev) break;
      prev = cur;
    }
    return JSON.parse(prev.replace(/\d{2}:\d{2}/g, 'HH:MM').split(code).join('CODE'));
  };
  return page;
}

const phaseIs = (page, word, ms = 15000) => page.waitFor(`(document.getElementById('phaseBadge')?.textContent || '').includes(${JSON.stringify(word)})`, `阶段：${word}`, ms);

/** 按页面上的提示完成夜间行动：需要选人就点选不是自己的座位，然后提交。返回 false 表示这名玩家今晚不用行动。 */
async function doNight(page) {
  await phaseIs(page, '暗夜');
  const btn = await page.waitFor(`(() => { const t = document.getElementById('advance')?.textContent || ''; return /提交行动|确认闭眼|等待天亮/.test(t) && t; })()`, '夜间按钮');
  if (/等待天亮/.test(btn)) return false;
  const m = btn.match(/提交行动 \((\d+)\/(\d+)\)/);
  if (m) {
    const n = Number(m[2]);
    const me = await page.mySeat();
    const count = await page.eval(`document.querySelectorAll('[data-seat]').length`);
    let picked = 0;
    for (let i = 0; i < count && picked < n; i++) {
      if (i === me) continue;
      if (!(await page.eval(`!document.querySelector('[data-seat="${i}"]').classList.contains('dead')`))) continue;
      await page.click(`[data-seat="${i}"]`);
      picked++;
    }
    await page.waitFor(`!document.getElementById('advance').disabled`, '选满夜间目标');
  }
  await page.click('#advance');
  await page.waitFor(`/等待|天亮|白天/.test(document.getElementById('advance')?.textContent || '') || /白天/.test(document.getElementById('phaseBadge')?.textContent || '')`, '提交后进入等待');
  return true;
}

/** 说书人逐条采纳 AI 建议，直到天亮。返回裁定次数。 */
async function resolveNight(st, player, ms = 30000) {
  let n = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if ((await player.phase()).includes('白天') || (await player.phase()).includes('终章')) return n;
    if (await st.exists('[data-st-decide="ai"]')) {
      await st.click('[data-st-decide="ai"]');
      n++;
      await st.waitFor(`!document.querySelector('[data-st-decide="ai"]') || document.querySelector('.st-pending b')?.textContent !== ${JSON.stringify(await st.text('.st-pending b'))}`, '裁定被受理', 8000).catch(() => {});
      continue;
    }
    await sleep(150);
  }
  throw new Error('夜晚没有在限定时间内结束');
}

async function tokensNotInUrls(pages) {
  for (const p of pages) {
    const t = await p.token();
    const leaked = t ? p.urls.filter(u => u.includes(t)) : [];
    check(`${p.name}：请求与 WebSocket 地址里没有玩家令牌（共 ${p.urls.length} 个）`, t && !leaked.length, leaked[0] || (t ? '' : '读不到令牌'));
  }
}

const apiRoom = async (base, code, token) => (await (await fetch(`${base}/api/rooms/${code}`, { headers: { 'X-Player-Token': token } })).json()).room;

// ───────────────────────── 服务端模式 ─────────────────────────

async function serverMode(cdp) {
  console.log('\n服务端模式');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-e2e-data-'));
  // 服务端与测试脚本在同一个进程里：给引擎的随机流设种子，房间号、身份、AI 裁定都固定，界面快照才可比较。
  setRandomStreams({ setup: seededRandom('e2e:setup'), rule: seededRandom('e2e:rule'), misc: seededRandom('e2e:misc'), id: seededRandom('e2e:id') });
  const app = await createAppServer({
    port: 0, host: '127.0.0.1', dataDir, quiet: true, cloudBridge: false, nightMinMs: 1500, enablePresets: false, adminToken: '', llm: { enabled: false }
  });
  const base = `http://127.0.0.1:${app.port}`;
  const pages = [];
  const ui = [];
  const snap = async (name, page, code) => ui.push({ name, page: page.name, ...(await page.ui(code)) });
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
    await host.waitFor(`(document.getElementById('humanCountDisplay')?.textContent || '').startsWith('3 真人')`, '房主看到三名真人');
    await snap('大厅·房主', host, code);

    await host.click('#storytellerBtn');
    await host.waitFor(`(document.getElementById('mySeatDisplay')?.textContent || '').includes('说书人席')`, '房主入座说书人席');
    await p2.waitFor(`(document.getElementById('storytellerDisplay')?.textContent || '').includes('房主')`, '玩家看到说书人入座');
    check('房主在场时，玩家看不到"接管房主"（按钮存在且隐藏）', (await p2.visible('#claimHostBtn')) === false);

    await host.click('#start');
    await host.waitFor(`!!document.querySelector('[data-st-setup-op="confirm"]')`, '发身份控制台');
    check('说书人看到发身份控制台（AI 方案与胜率评估）', (await host.text('#stConsole')).includes('配板强度评估'));
    await snap('发身份·说书人', host, code);
    await host.click('[data-st-setup-op="confirm"]');
    await phaseIs(p2, '暗夜');
    check('确认发牌后进入首夜', true);
    check('玩家看到自己的身份', /阵营/.test(await p2.text('#identityBody')));
    await snap('首夜·玩家二', p2, code);

    const othersStatus = await p2.eval(`(() => { const mine = document.querySelector('.seat.me'); return [...document.querySelectorAll('.seat')].filter(s => s !== mine && /行动中|已闭眼/.test(s.querySelector('.seattag')?.textContent || '')).length; })()`);
    check('夜里看不到别人的"行动中/已闭眼"', othersStatus === 0, `看到 ${othersStatus} 个`);
    const stSees = await host.eval(`[...document.querySelectorAll('.seat .seattag')].filter(t => /行动中|已闭眼/.test(t.textContent)).length`);
    check('对照：说书人能看到每名真人的夜间状态', stSees >= 2, `看到 ${stSees} 个`);

    check('玩家二完成夜间行动', await doNight(p2));
    check('玩家四完成夜间行动', await doNight(p4));
    if (await host.waitFor(`!!document.querySelector('[data-st-decide="ai"]') || /白天/.test(document.getElementById('phaseBadge')?.textContent || '')`, '首个裁定或天亮').catch(() => false)) {
      if (await host.exists('[data-st-decide="ai"]')) await snap('首夜裁定·说书人', host, code);
    }
    const decided = await resolveNight(host, p2);
    await phaseIs(p2, '白天');
    check(`说书人逐条裁定（${decided} 次）后天亮`, true);
    check('黎明后玩家看到天亮公告', (await p2.text('#logs')).includes('黎明到来'));
    await snap('第一天·玩家二', p2, code);

    // 提名与投票：玩家二提名玩家四，三名真人表决。
    const t4 = await p4.mySeat();
    await p2.click(`[data-seat="${t4}"]`);
    await p2.waitFor(`!!document.getElementById('nominateBtn') && !document.getElementById('nominateBtn').disabled`, '提名按钮');
    await p2.click('#nominateBtn');
    await phaseIs(p4, '表决');
    await snap('表决·玩家四', p4, code);
    await p2.click('#voteYesBtn');
    await p4.click('#voteNoBtn');
    await p2.waitFor(`(document.getElementById('logs')?.textContent || '').includes('投票结束')`, '投票结算');
    check('提名、表决、计票走通', true);

    // 私聊与说书人私发信息。
    await p2.setValue('#chatTargetSelect', String(t4));
    await p2.setValue('#chatInput', '端到端私聊测试');
    await p2.eval(`document.getElementById('chatForm').requestSubmit()`);
    await p4.waitFor(`(document.getElementById('logs')?.textContent || '').includes('端到端私聊测试')`, '私聊送达');
    const outsider = await apiRoom(base, code, 'p_e2e_outsider_token');
    check('私聊送达对方，旁观者看不到', (await p4.text('#logs')).includes('端到端私聊测试') && !JSON.stringify(outsider?.logs || []).includes('端到端私聊测试'));
    const s2 = await p2.mySeat();
    await host.setValue('#stToolSeat', String(s2));
    await host.setValue('#stToolText', '说书人私下告知的测试信息');
    await host.click('[data-st-tool="info"]');
    await p2.waitFor(`(document.getElementById('logs')?.textContent || '').includes('说书人私下告知的测试信息')`, '说书人私发信息送达');
    check('说书人魔典工具私发信息', !(await p4.text('#logs')).includes('说书人私下告知的测试信息'));

    // 中途加入要房主批准。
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

    // 第二夜：服务端统一夜晚时长 1.5 秒，到点前不会天亮。
    if ((await host.phase()).includes('白天')) {
      await host.click('#advance');
      await phaseIs(p2, '暗夜');
      for (const p of [p2, p4, late]) await doNight(p); // 已死的玩家看到"等待天亮"，直接返回
      const t0 = Date.now();
      await resolveNight(host, p2, 40000);
      const nightMs = Date.now() - t0;
      const ph = await p2.phase();
      if (ph.includes('白天')) {
        check(`第二夜天亮（结算 ${nightMs} 毫秒，不短于服务端最短夜晚）`, nightMs >= 1000, `${nightMs} 毫秒`);
        await snap('第二天·玩家二', p2, code);
      } else check('第二夜之后对局已结束', ph.includes('终章'), ph);
    }

    // 终局：说书人裁定（确认框由脚本接受）→ 复盘 → 问卷。
    if (!(await p2.phase()).includes('终章')) await host.click('[data-st-tool="end-good"]');
    await phaseIs(p2, '终章');
    await snap('终局·玩家二', p2, code);
    await p2.click('#openReviewBtn');
    await p2.waitFor(`document.getElementById('modal')?.open && !!document.querySelector('[data-feedback="fun"][data-value="4"]')`, '复盘与问卷');
    await p2.click('[data-feedback="fun"][data-value="4"]');
    const t2 = await p2.token();
    const deadline = Date.now() + 6000;
    let fb = null;
    while (Date.now() < deadline && !(fb = (await apiRoom(base, code, t2))?.myFeedback)?.fun) await sleep(150);
    check('终局复盘的问卷提交到服务端', fb?.fun === 4, JSON.stringify(fb));

    await tokensNotInUrls(pages);

    if (RECORD_UI) {
      fs.mkdirSync(path.dirname(UI_FILE), { recursive: true });
      fs.writeFileSync(UI_FILE, `${JSON.stringify({ note: '由 node scripts/e2e.mjs --record-ui 生成：服务端模式关键界面的文字快照', checkpoints: ui }, null, 1)}\n`);
      console.log(`  已录制界面快照 ${ui.length} 个 → ${path.relative(ROOT, UI_FILE)}`);
    } else if (fs.existsSync(UI_FILE)) {
      const rec = JSON.parse(fs.readFileSync(UI_FILE, 'utf8')).checkpoints;
      check(`界面快照数量一致（${ui.length}）`, rec.length === ui.length, `录制 ${rec.length} 个，现在 ${ui.length} 个`);
      for (const r of rec) {
        const cur = ui.find(x => x.name === r.name);
        const diffs = cur ? Object.keys(r).filter(k => r[k] !== cur[k]) : ['（缺失）'];
        check(`界面快照：${r.name}`, !diffs.length, diffs.map(k => `${k}\n      录制：${String(r[k]).slice(0, 300)}\n      现在：${String(cur?.[k]).slice(0, 300)}`).join('\n    '));
      }
    } else check('界面快照文件存在（先运行 --record-ui）', false);
  } finally {
    for (const p of pages) check(`${p.name}：没有脚本错误、资源加载失败或 4xx/5xx`, !p.errors.length, p.errors.slice(0, 3).join(' | '));
    setRandomStreams(null);
    await app.close();
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
}

// ───────────────────────── 梦殒春宵（服务端模式，真人说书人） ─────────────────────────
// AI 说书人局的梦殒春宵每晚至少 15–20 秒；真人说书人局没有这个等待，所以用说书人席走完首夜与第一天：
// 大厅切换剧本、角色图鉴、发身份控制台（梦殒春宵的角色、镜像双子的对立双子）、夜里选人加选角色、可选能力、
// 白天能力（艺术家结构化提问、杂耍艺人猜测）、公开声明身份、举报疯狂、说书人按违反疯狂处决。
// 这里的检查与暗流涌动的界面快照（test/golden/ui-v1.json）分开，不录快照。

async function bmrMode(cdp) {
  console.log('\n黯月初升（服务端模式 · 真人说书人）');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-e2e-bmr-'));
  setRandomStreams(Object.fromEntries(['setup', 'rule', 'misc', 'id'].map(k => [k, seededRandom('e2e-bmr:' + k)])));
  const app = await createAppServer({
    port: 0, host: '127.0.0.1', dataDir, quiet: true, cloudBridge: false, nightMinMs: 1000, enablePresets: false, adminToken: '', llm: { enabled: false }
  });
  const base = `http://127.0.0.1:${app.port}`;
  const pages = [];
  async function open(name) {
    const page = await openPage(cdp, await newContext(cdp), name);
    pages.push(page);
    await page.goto(base + '/');
    await page.setValue('#playerName', name);
    return page;
  }
  try {
    const host = await open('月·房主');
    await host.setValue('#createSeatCountSelect', '5');
    await host.click('#createRoomBtn');
    const code = await host.waitFor(`document.getElementById('roomCodeDisplay')?.textContent.trim().match(/^[A-Z0-9]{6}$/)?.[0]`, '黯月建房');
    await host.setValue('#editionSelect', 'bmr');
    await host.waitFor(`document.getElementById('scriptArtName')?.textContent === '黯月初升'`, '切换黯月初升');
    const players = [];
    for (let i = 1; i <= 3; i++) {
      const p = await open('月·旅人' + i);
      await p.setValue('#roomCodeInput', code);
      await p.click('#joinRoomBtn');
      await p.waitFor(`/号玩家位/.test(document.getElementById('mySeatDisplay')?.textContent || '')`, '入座');
      players.push(p);
    }
    const [speaker] = players;
    await speaker.click('#rolesNav');
    await speaker.waitFor(`document.querySelectorAll('#modalBody .rolecard').length === 25`, '黯月初升图鉴');
    check('黯月初升的角色图鉴有 25 人和教父配比提示', (await speaker.text('#modalBody')).includes('教父在场') && await speaker.exists('[data-cs-role="zombuul"]'));
    await speaker.click('#closeModal');
    await speaker.click('#rulesNav');
    check('黯月初升玩法指南包含复查死亡玩家的提示', (await speaker.text('#modalBody')).includes('再次提名'));
    await speaker.click('#closeModal');
    await host.click('#storytellerBtn');
    await host.waitFor(`document.getElementById('mySeatDisplay').textContent.includes('说书人席')`, '说书人入座');
    await host.click('#start');
    await host.waitFor(`!!document.querySelector('[data-st-setup-op="confirm"]')`, '配板');
    const hostToken = await host.token();
    const state = () => apiRoom(base, code, hostToken);
    const draft = (await state()).storytellerView.setupDraft;
    const [demon, tinker] = (await state()).seats.filter(s => s.occupantType === 'bot').map(s => s.index);
    async function setRole(i, role) {
      const sel = `[data-st-setup-role="${i}"]`;
      if (await host.eval(`document.querySelector('${sel}').value === '${role}'`)) return;
      await host.setValue(sel, role);
      const start = Date.now();
      while ((await state()).storytellerView.setupDraft.roles[i] !== role) {
        if (Date.now() - start > 8000) throw new Error('配板失败 ' + role);
        await sleep(80);
      }
      await host.waitFor(`document.querySelector('${sel}').value === '${role}'`, '配板 ' + role);
    }
    await setRole(draft.roles.findIndex(r => ['zombuul', 'po', 'shabaloth', 'pukka'].includes(r)), 'zombuul');
    await setRole(demon, 'zombuul');
    await setRole(tinker, 'tinker');
    for (const [i, p] of players.entries()) await setRole(await p.mySeat(), ['gossip', 'fool', 'mastermind'][i]);
    await host.click('[data-st-setup-op="confirm"]');
    for (const p of players) await doNight(p);
    await host.waitFor(`!!document.querySelector('input[name="stc"][value="no"]')`, '修补匠首夜裁定');
    await host.click('input[name="stc"][value="no"]');
    await host.click('[data-st-decide="pick"]');
    await phaseIs(speaker, '白天');
    check('首夜修补匠选择不发动，白天显示两种公开声明', await speaker.visible('#gossipFree') && await speaker.visible('[data-snv="gossip"]'));
    await speaker.setValue('[data-ask-kind]', 'role_in_play');
    await speaker.setValue('[data-ask="role"]', 'po');
    await speaker.click('[data-snv="gossip"]');
    await host.waitFor(`document.getElementById('stConsole').textContent.includes('珀】在场（假）')`, '说书人看到声明真假');
    check('玩家只见公开声明，真假留在魔典中', !(await speaker.text('#logs')).includes('珀】在场（假）'));
    check('魔典提供和平主义者预设', await host.exists('[data-st-ruling="pacifist"]'));
    await host.setValue('#stToolSeat', String(tinker));
    await host.click('[data-st-tool="tinker_kill"]');
    await speaker.waitFor(`document.querySelector('[data-seat="${tinker}"]').classList.contains('dead')`, '修补匠死亡');
    check('修补匠工具通过死亡管线', true);
    for (let day = 1; day <= 2; day++) {
      await speaker.click(`[data-seat="${demon}"]`);
      await speaker.waitFor(`document.getElementById('nominateBtn')?.disabled === false`, '提名按钮');
      await speaker.click('#nominateBtn');
      for (const p of players) {
        await phaseIs(p, '表决');
        await p.click('#voteYesBtn');
      }
      await host.waitFor(`document.getElementById('logs').textContent.split('投票结束').length > ${day}`, '投票结束');
      await host.click('#advance');
      await phaseIs(speaker, '暗夜');
      if (day === 1) {
        check('僵怖首次处决仅说书人见假死', (await host.text('#identityBody')).includes('假死') &&
          await speaker.eval(`document.querySelector('[data-seat="${demon}"]').classList.contains('dead')`));
        for (const p of players) await doNight(p);
        await phaseIs(speaker, '白天');
      } else {
        check('再次提名假死僵怖并处决，触发主谋延长', !!(await state()).storytellerView.edition.mastermind);
      }
    }
    await tokensNotInUrls(pages);
  } finally {
    for (const p of pages) check(p.name + ' 无页面错误', !p.errors.length, p.errors.slice(0, 3).join(' | '));
    setRandomStreams(null);
    await app.close();
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
}

async function snvMode(cdp) {
  console.log('\n梦殒春宵（服务端模式 · 真人说书人）');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-e2e-snv-'));
  setRandomStreams({ setup: seededRandom('e2e-snv:setup'), rule: seededRandom('e2e-snv:rule'), misc: seededRandom('e2e-snv:misc'), id: seededRandom('e2e-snv:id') });
  const app = await createAppServer({
    port: 0, host: '127.0.0.1', dataDir, quiet: true, cloudBridge: false, nightMinMs: 1500, enablePresets: false, adminToken: '', llm: { enabled: false }
  });
  const base = `http://127.0.0.1:${app.port}`;
  const pages = [];
  const waitLog = (p, s, label, ms = 12000) => p.waitFor(`(document.getElementById('logs')?.textContent || '').includes(${JSON.stringify(s)})`, label, ms);
  const until = async (fn, label, ms = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(100); }
    throw new Error(`等待超时：${label}`);
  };
  // 记下页面上出现过的提示（操作失败时服务端的错误信息会显示在提示里），出错时一并打印，便于排查。
  const watchToasts = p => p.eval(`(() => { const t = document.getElementById('toast'); window.__toasts = []; new MutationObserver(() => window.__toasts.push(t.textContent)).observe(t, { childList: true, characterData: true, subtree: true }); return true; })()`);
  const toastsOf = p => p.eval(`(window.__toasts || []).slice(-6).join(' / ')`).catch(() => '');
  try {
    const host = await openPage(cdp, await newContext(cdp), '梦·房主');
    pages.push(host);
    await host.goto(`${base}/`);
    await watchToasts(host);
    await host.setValue('#playerName', '房主');
    await host.setValue('#createSeatCountSelect', '7');
    await host.click('#createRoomBtn');
    const code = (await host.waitFor(`(document.getElementById('roomCodeDisplay')?.textContent || '').trim().match(/^[A-Z0-9]{6}$/)?.[0]`, '建房')).trim();
    check(`建房后大厅有剧本选择，默认暗流涌动（${code}）`, (await host.visible('#editionRow')) && (await host.eval(`document.getElementById('editionSelect').value`)) === 'tb' && !(await host.visible('#editionNote')));
    check('大厅只列出已开放剧本', await host.eval(`Array.from(document.getElementById('editionSelect').options, o => o.value).join(',') === 'tb,snv,bmr'`));
    await host.setValue('#editionSelect', 'snv');
    await host.waitFor(`(document.getElementById('scriptArtSub')?.textContent || '').includes('梦殒春宵 25角色')`, '切换为梦殒春宵');
    check('切换剧本后显示梦殒春宵与实验性说明', (await host.visible('#editionNote')) && (await host.text('#scriptArtName')) === '梦殒春宵' && (await host.text('#editionNote')).includes('实验性剧本'));

    const p2 = await openPage(cdp, await newContext(cdp), '梦·玩家二');
    const p3 = await openPage(cdp, await newContext(cdp), '梦·玩家三');
    const p4 = await openPage(cdp, await newContext(cdp), '梦·玩家四');
    pages.push(p2, p3, p4);
    for (const [p, nm] of [[p2, '玩家二'], [p3, '玩家三'], [p4, '玩家四']]) {
      await p.goto(`${base}/`);
      await watchToasts(p);
      await p.setValue('#playerName', nm);
      await p.setValue('#roomCodeInput', code);
      await p.click('#joinRoomBtn');
      await p.waitFor(`/号玩家位/.test(document.getElementById('mySeatDisplay')?.textContent || '')`, '入座');
    }
    const [s2, s3, s4] = [await p2.mySeat(), await p3.mySeat(), await p4.mySeat()];
    check('玩家看到当前剧本且不能切换', await p2.eval(`(() => { const s = document.getElementById('editionSelect'); return s.value === 'snv' && s.disabled; })()`));
    check('公屏有剧本切换公告', (await p2.text('#logs')).includes('剧本切换为《梦殒春宵》'));

    // 角色图鉴、通用过场动画、玩法指南都按房间的剧本。
    await p2.click('#rolesNav');
    await p2.waitFor(`document.getElementById('modal')?.open`, '打开角色图鉴');
    const guideTitle = await p2.text('#modalTitle');
    const guideBody = await p2.text('#modalBody');
    check('角色图鉴按房间剧本显示（梦殒春宵 25 角色）', guideTitle.includes('梦殒春宵 25 角色') && guideBody.includes('钟表匠') && !guideBody.includes('洗衣妇'), guideTitle);
    await p2.click('.rolecard[data-cs-role="clockmaker"]');
    await p2.waitFor(`document.getElementById('cutscene').classList.contains('show') && document.querySelector('#cutscene .cs-title').textContent.includes('钟表匠')`, '梦殒春宵角色的过场动画');
    check('梦殒春宵的角色卡片播放通用过场动画', true);
    await p2.click('#cutscene');
    await p2.click('#rulesNav');
    await p2.waitFor(`document.getElementById('modal')?.open`, '打开玩法指南');
    check('玩法指南按房间剧本显示', (await p2.text('#modalTitle')).includes('梦殒春宵'), await p2.text('#modalTitle'));
    await p2.click('#closeModal');

    // 房主入座说书人席，开局进入发身份控制台。
    await host.click('#storytellerBtn');
    await host.waitFor(`(document.getElementById('mySeatDisplay')?.textContent || '').includes('说书人席')`, '房主入座说书人席');
    await host.click('#start');
    await host.waitFor(`!!document.querySelector('[data-st-setup-op="confirm"]')`, '发身份控制台');
    const optText = await host.eval(`[...document.querySelectorAll('[data-st-setup-role="0"] option')].map(o => o.textContent).join(' ')`);
    check('发身份控制台只列梦殒春宵的角色', /钟表匠/.test(optText) && /涡流/.test(optText) && !/洗衣妇|小恶魔/.test(optText), optText.slice(0, 80));

    // 用控制台改身份：玩家二洗脑师、玩家三杂耍艺人、玩家四哲学家，AI 座位上放亡骨魔与镜像双子。
    const hostToken = await host.token();
    const draft = async () => (await apiRoom(base, code, hostToken))?.storytellerView?.setupDraft;
    const bots = (await apiRoom(base, code, hostToken)).seats.filter(s => s.occupantType === 'bot').map(s => s.index);
    const setRole = async (seat, role) => {
      await host.setValue(`[data-st-setup-role="${seat}"]`, role);
      await until(async () => (await draft())?.roles?.[seat] === role, `${seat + 1}号改为 ${role}`);
      await host.waitFor(`document.querySelector('[data-st-setup-role="${seat}"]')?.value === ${JSON.stringify(role)}`, `控制台显示 ${seat + 1}号为 ${role}`);
    };
    const demonAt = (await draft()).roles.findIndex(r => ['fanggu', 'vigormortis', 'nodashii', 'vortox'].includes(r));
    await setRole(demonAt, 'vigormortis');
    await setRole(bots[0], 'vigormortis'); // 选中已分配的角色时两座互换：恶魔挪到 AI 座位
    await setRole(s2, 'cerenovus');
    await setRole(s3, 'juggler');
    await setRole(s4, 'philosopher');
    await setRole(bots[1], 'eviltwin');
    await host.waitFor(`!!document.querySelector('[data-st-setup="twin"]')`, '镜像双子的对立双子选择');
    const twinOpts = await host.eval(`[...document.querySelectorAll('[data-st-setup="twin"] option')].map(o => +o.value)`);
    const twinSeat = bots.slice(2).find(b => twinOpts.includes(b));
    check('镜像双子在场时出现对立双子选择（只列善良玩家）', twinSeat != null && ![bots[0], bots[1], s2].some(x => twinOpts.includes(x)), JSON.stringify(twinOpts));
    await host.setValue('[data-st-setup="twin"]', String(twinSeat));
    await until(async () => (await draft())?.twin === twinSeat, '设置对立双子');
    const d1 = await draft();
    check('说书人改身份与对立双子生效', d1.roles[s2] === 'cerenovus' && d1.roles[s3] === 'juggler' && d1.roles[s4] === 'philosopher' && d1.roles[bots[0]] === 'vigormortis' && d1.twin === twinSeat, JSON.stringify(d1.roles));

    await host.click('[data-st-setup-op="confirm"]');
    await phaseIs(p2, '暗夜');
    check('身份面板显示梦殒春宵的角色与阵营', (await p2.text('#identityBody')).includes('洗脑师') && (await p2.text('#identityBody')).includes('邪恶阵营') && (await p4.text('#identityBody')).includes('哲学家'));
    check('说书人魔典显示提醒标记（对立双子）', (await host.text('#identityBody')).includes('对立双子'), (await host.text('#identityBody')).slice(-120));

    // 首夜：洗脑师选人并选角色；哲学家只选角色（可以不使用）；杂耍艺人确认闭眼。
    await p2.waitFor(`!!document.querySelector('[data-pick-char="savant"]')`, '洗脑师的角色选择');
    check('洗脑师只能选善良角色', !(await p2.exists('[data-pick-char="witch"]')) && (await p2.eval(`document.getElementById('advance').disabled`)), await p2.text('#advance'));
    await p2.click(`[data-seat="${s4}"]`);
    await p2.click('[data-pick-char="savant"]');
    await p2.waitFor(`!document.getElementById('advance').disabled && /角色 1\\/1/.test(document.getElementById('advance').textContent)`, '洗脑师选满');
    await p2.click('#advance');
    await waitLog(p2, '疯狂"地证明自己是【博学者】', '洗脑师的回执');
    check('洗脑师提交「选人 + 选角色」', true);

    await p4.waitFor(`!!document.querySelector('[data-pick-char="artist"]')`, '哲学家的角色选择');
    check('可选能力有「今晚不使用能力」按钮', (await p4.text('#skipNightBtn')).includes('今晚不使用能力') && (await p4.eval(`document.getElementById('advance').disabled`)));
    await p4.click('[data-pick-char="artist"]');
    await p4.waitFor(`!document.getElementById('advance').disabled`, '哲学家选满');
    await p4.click('#advance');
    await waitLog(p4, '你选择获得【艺术家】的能力', '哲学家的回执');
    check('哲学家选择获得艺术家的能力', true);

    await p3.waitFor(`/确认闭眼/.test(document.getElementById('advance')?.textContent || '')`, '杂耍艺人首夜无需选人');
    await p3.click('#advance');
    const decided = await resolveNight(host, p2);
    await phaseIs(p2, '白天');
    check(`说书人裁定（${decided} 次）后进入第一天`, true);

    // 第一天：身份面板、疯狂要求、面板里的白天能力。
    await p4.waitFor(`(document.getElementById('identityBody')?.textContent || '').includes('疯狂地证明自己是【博学者】')`, '疯狂要求出现在身份面板');
    check('身份面板显示获得的能力与疯狂要求', (await p4.text('#identityBody')).includes('已获得【艺术家】的能力'));
    check('白天面板有艺术家提问与公开声明', (await p4.visible('#snvPanel')) && (await p4.exists('[data-snv="artist"]')) && (await p4.exists('[data-snv="declare"]')));
    check('白天面板有杂耍艺人猜测', await p3.exists('[data-jg-seat="4"]'));
    check('梦殒春宵不显示猎手开枪', !(await p2.exists('#skillModalBtn')));
    await p2.click(`[data-seat="${s4}"]`);
    await p2.waitFor(`!!document.getElementById('nominateBtn')`, '提名按钮');
    check('选中座位后只有提名与私聊，没有猎手', !(await p2.text('#choices')).includes('猎手'), await p2.text('#choices'));
    await p2.click(`[data-seat="${s4}"]`);
    await host.waitFor(`(document.getElementById('stConsole')?.textContent || '').includes('疯狂与举报')`, '说书人看到疯狂块');
    check('说书人控制台列出被要求疯狂的玩家', (await host.text('#stConsole')).includes(`${s4 + 1}号`) && (await host.text('#stConsole')).includes('暂未违反'));

    // 公开声明身份、举报疯狂。
    check('公开声明默认选中被要求的角色', (await p4.eval(`document.getElementById('declareRole').value`)) === 'savant');
    await p4.click('[data-snv="declare"]');
    await waitLog(p2, '公开声明：我是【博学者】', '公开声明出现在公屏');
    check('公开声明身份出现在公屏', true);
    await p2.setValue('#reportSeat', String(s4));
    await p2.click('[data-snv="report"]');
    await waitLog(p2, '你的举报已送达说书人', '举报回执');
    await host.waitFor(`(document.getElementById('stConsole')?.textContent || '').includes('${s2 + 1}号 → ${s4 + 1}号')`, '说书人看到举报');
    check('举报只有举报者收到回执，说书人看到举报', !(await p4.text('#logs')).includes('举报已送达'));

    // 艺术家：结构化提问"2 号是邪恶阵营吗"，健康的艺术家只能得到真话。
    await p4.setValue('[data-ask-kind]', 'align_is');
    await p4.waitFor(`!!document.querySelector('[data-ask="align"]')`, '提问字段随种类变化');
    await p4.setValue('[data-ask="seat"]', String(s2));
    await p4.setValue('[data-ask="align"]', 'evil');
    check('提问预览', (await p4.text('[data-ask-preview]')).includes(`${s2 + 1}号是邪恶阵营`), await p4.text('[data-ask-preview]'));
    await p4.click('[data-snv="artist"]');
    await waitLog(p4, '你私下问说书人', '提问回执');
    await until(async () => {
      if ((await p4.text('#logs')).includes('说书人的回答是')) return true;
      // 醉/毒的艺术家有两个合法回答，会挂起等说书人裁定：采纳一次后等这条裁定消失，避免对过期的裁定重复点击。
      if (await host.exists('[data-st-decide="ai"]')) {
        const t = await host.text('.st-pending b');
        await host.click('[data-st-decide="ai"]').catch(() => {});
        await host.waitFor(`document.querySelector('.st-pending b')?.textContent !== ${JSON.stringify(t)}`, '裁定被受理', 8000).catch(() => {});
      }
      return false;
    }, '艺术家收到回答', 15000);
    check('艺术家收到说书人的回答（真话：是）', (await p4.text('#logs')).includes('说书人的回答是：【是】'));
    await p4.waitFor(`!document.querySelector('[data-snv="artist"]')`, '用过后提问按钮消失');

    // 杂耍艺人公开猜测。
    await p3.setValue('[data-jg-seat="0"]', String(s2));
    await p3.setValue('[data-jg-role="0"]', 'cerenovus');
    await p3.setValue('[data-jg-seat="1"]', String(s4));
    await p3.setValue('[data-jg-role="1"]', 'artist');
    await p3.click('[data-snv="juggler"]');
    await waitLog(p2, '公开猜测', '杂耍艺人的猜测出现在公屏');
    check('杂耍艺人公开猜测', (await p2.text('#logs')).includes(`${s2 + 1}号是【洗脑师】`));

    // 改口声明别的角色 → 违反疯狂 → 说书人按违反疯狂处决（算作今天的处决，直接入夜）。
    await p4.setValue('#declareRole', 'clockmaker');
    await p4.click('[data-snv="declare"]');
    await host.waitFor(`(document.getElementById('stConsole')?.textContent || '').includes('违反：')`, '说书人看到违反疯狂');
    check('违反疯狂时处决按钮高亮可用', await host.eval(`(() => { const b = document.querySelector('[data-st-mad="${s4}"]'); return !!b && !b.disabled && b.classList.contains('danger'); })()`));
    await host.click(`[data-st-mad="${s4}"]`);
    await phaseIs(p2, '暗夜').catch(async e => { throw new Error(`${e.message}；说书人页面提示：${await toastsOf(host)}`); });
    check('按违反疯狂处决后入夜', (await p2.text('#logs')).includes('没有做到"疯狂"，被处决') && (await p2.eval(`document.querySelector('[data-seat="${s4}"]').classList.contains('dead')`)));

    await host.click('[data-st-tool="end-good"]');
    await phaseIs(p2, '终章');
    check('说书人裁定终局', true);
    await tokensNotInUrls(pages);
  } finally {
    for (const p of pages) {
      const extra = p.errors.length ? `；页面提示：${await toastsOf(p)}` : '';
      check(`${p.name}：没有脚本错误、资源加载失败或 4xx/5xx`, !p.errors.length, p.errors.slice(0, 3).join(' | ') + extra);
    }
    setRandomStreams(null);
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

async function singleFilePrecheck() {
  const stale = staleOutputs();
  if (stale.length) throw new Error(`单文件版与源文件不一致（${stale.join('、')}），请先 npm run build`);
  // 单文件版会探测 http://localhost:3000，那里有服务就会连上去，测的就不是单文件模式了。
  if (await portBusy(3000)) throw new Error('本机 3000 端口有服务在运行，请先停掉它再测单文件模式');
  return pathToFileURL(path.join(ROOT, 'index.html')).href;
}

async function singleMode(cdp) {
  console.log('\n单文件模式');
  const url = await singleFilePrecheck();
  const pages = [];
  try {
    const ctx = await newContext(cdp);
    const a = await openPage(cdp, ctx, '单文件·房主');
    pages.push(a);
    await a.goto(url);
    await a.setValue('#playerName', '甲');
    await a.setValue('#createSeatCountSelect', '6');
    await a.click('#createRoomBtn');
    const code = (await a.waitFor(`(document.getElementById('roomCodeDisplay')?.textContent || '').trim().match(/^[A-Z0-9]{6}$/)?.[0]`, '本机开房', 20000)).trim();
    check(`无服务端、连不上公共 MQTT 时本机开房（${code}）`, Boolean(code));
    // 单文件版的 <meta> CSP：即使有 HTML 被注入页面，内联事件脚本也不会执行。
    const probe = await a.eval(`new Promise(r => {
      window.__cspProbe = true;
      window.__csp.length = 0;
      const d = document.createElement('div');
      d.innerHTML = '<img src="data:," onerror="window.__xss = 1">';
      document.body.append(d);
      setTimeout(() => {
        d.remove();
        window.__cspProbe = false;
        r({ meta: Boolean(document.querySelector('meta[http-equiv="Content-Security-Policy"]')), ran: Boolean(window.__xss), blocked: window.__csp.filter(v => v.startsWith('script-src')).length });
      }, 500);
    })`);
    check('单文件版内嵌 CSP：被注入的内联事件脚本不执行', probe.meta && !probe.ran && probe.blocked > 0, JSON.stringify(probe));

    const b = await openPage(cdp, ctx, '单文件·第二个标签页');
    pages.push(b);
    await b.goto(`${url}?room=${code}`);
    await b.waitFor(`/号玩家位/.test(document.getElementById('mySeatDisplay')?.textContent || '')`, '同一浏览器的另一个标签页入座', 15000);
    check('同一浏览器的第二个标签页能加入本机房间', (await b.mySeat()) > 0);
    await a.waitFor(`(document.getElementById('humanCountDisplay')?.textContent || '').startsWith('2 真人')`, '房主看到第二名真人');
    await a.click('#start');
    await doNight(a);
    await doNight(b);
    await phaseIs(a, '白天');
    await phaseIs(b, '白天');
    check('AI 说书人结算首夜，两边都进入白天', true);

    // 临时切换说书人视图，只在当前页面渲染，不改动房间存档。
    const stText = await a.eval(`(() => {
      const saved = room, label = '甲 & <em>乙</em> "丙"';
      try {
        const view = { waiting: ['1'], log: [{ day: 1, title: label, chosen: label }] };
        room = { ...saved, phase: 'night', viewer: { isStoryteller: true }, storytellerView: view };
        renderStConsole();
        const panel = document.getElementById('stConsole');
        const tag = document.createElement('div');
        tag.innerHTML = seatTag({ alive: true, roleName: label }, 1, 'day', true);
        return {
          waiting: panel.textContent.includes('等待玩家夜间行动：2号'),
          log: panel.querySelector('.st-log-item b')?.textContent === label,
          tag: tag.textContent === label && !tag.querySelector('em')
        };
      } finally {
        room = saved;
        renderStConsole();
      }
    })()`);
    check('说书人控制台按数字显示等待座号，记录和座位标签保留文字原样', stText.waiting && stText.log && stText.tag, JSON.stringify(stText));

    const dev = await openPage(cdp, await newContext(cdp), '单文件·?dev=1');
    pages.push(dev);
    await dev.goto(`${url}?dev=1`);
    await dev.setValue('#customCodeInput', 'IMP001');
    await dev.click('#soloStartBtn');
    await phaseIs(dev, '暗夜', 20000);
    const devNotice = await dev.text('#roomNotice');
    const devRole = await dev.text('#identityBody');
    check('?dev=1 时预设房间号生效并提示', devNotice.includes('测试预设局') && devRole.includes('小恶魔'), `${devNotice.slice(0, 30)} / ${devRole.slice(0, 20)}`);

    const plain = await openPage(cdp, await newContext(cdp), '单文件·默认');
    pages.push(plain);
    await plain.goto(url);
    await plain.setValue('#customCodeInput', 'IMP001');
    await plain.click('#soloStartBtn');
    await phaseIs(plain, '暗夜', 20000);
    check('默认不启用预设房间号', !(await plain.text('#roomNotice')).includes('测试预设局'));
    await tokensNotInUrls(pages);
  } finally {
    for (const p of pages) check(`${p.name}：没有脚本错误或资源加载失败`, !p.errors.length, p.errors.slice(0, 3).join(' | '));
  }
}

// ───────────────────────── 跨网云模式 ─────────────────────────

async function cloudMode(cdp) {
  console.log('\n跨网云模式（进程内迷你 broker）');
  const url = await singleFilePrecheck();
  const broker = await miniBroker();
  // 页面加载前把公共 broker 的地址改写到本地 broker；页面代码不变。
  const initScript = `(() => {
    const W = window.WebSocket;
    function Rewired(u, p) { return new W(/emqx\\.io/.test(String(u)) ? ${JSON.stringify(broker.url)} : u, p); }
    Rewired.prototype = W.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Rewired[k] = W[k];
    window.WebSocket = Rewired;
  })();`;
  const TP = cloudTopics('');
  const bus = new MqttRoomBus(null, { urls: [broker.url] });
  // 公共主题上的伪造者：订阅命令主题收集命令包，并发布 updatedAt 极大的假快照。
  const evil = new MqttRoomBus(null, { urls: [broker.url] });
  const attacker = {};
  await ensureCloudKeys(attacker);
  const pubKey = jwk => ({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
  const evilKeys = { ecdh: pubKey(attacker.cloudKeys.ecdh.pub), sign: pubKey(attacker.cloudKeys.sign.pub) };
  const stolen = [];
  const pages = [];
  try {
    const host = await openPage(cdp, await newContext(cdp), '云·房主', { initScript });
    pages.push(host);
    await host.goto(url);
    await host.waitFor('bus?.connected === true', '房主连上本地 broker', 15000);
    await host.setValue('#playerName', '云房主');
    await host.setValue('#createSeatCountSelect', '7');
    await host.click('#createRoomBtn');
    const code = (await host.waitFor(`(document.getElementById('roomCodeDisplay')?.textContent || '').trim().match(/^[A-Z0-9]{6}$/)?.[0]`, '浏览器房主建房', 25000)).trim();
    check(`浏览器房主建房（${code}）`, Boolean(code));
    bus.subscribe(TP.state(code), () => {});
    const snap0 = await (async () => { for (let t = 0; t < 120; t++) { const s = bus.retainedCache.get(TP.state(code)); if (s) return s; await sleep(100); } return null; })();
    check('broker 上有签名的房间快照', Boolean(snap0?.sig),
      `房主已订阅命令=${broker.hasSubscription(TP.cmd(code))}，已有保留帧=${broker.hasRetained(TP.state(code))}，观察端在线=${bus.connected}`);
    const fp = await host.eval(`keyFingerprint(loadLocal(${JSON.stringify(code)}).cloudKeys.sign.pub)`);

    const friend = await openPage(cdp, await newContext(cdp), '云·朋友', { initScript });
    pages.push(friend);
    await friend.goto(`${url}?room=${code}#h=${fp}`);
    await friend.waitFor(`/号玩家位/.test(document.getElementById('mySeatDisplay')?.textContent || '')`, '朋友经邀请链接入座', 25000);
    check('朋友通过带指纹的邀请链接加入', (await friend.mySeat()) > 0);
    await host.waitFor(`(document.getElementById('humanCountDisplay')?.textContent || '').startsWith('2 真人')`, '房主看到朋友入座', 15000);

    // 伪造两帧 updatedAt 极大的快照：一帧沿用真快照、只换上伪造者的 ECDH 公钥（签名随之失效），一帧用伪造者自己的密钥重新签名。
    // 朋友的页面必须照常收到之后的真快照，也不能把令牌加密给伪造者的公钥。
    evil.subscribe(TP.cmd(code), p => stolen.push(p));
    const real = bus.retainedCache.get(TP.state(code));
    const { sig: _sig, ...realBody } = real;
    evil.publish(TP.state(code), { ...real, updatedAt: 9e15, hostKeys: { ...real.hostKeys, ecdh: evilKeys.ecdh } }, true);
    evil.publish(TP.state(code), await signCloudPayload(attacker.cloudKeys.sign.priv, { ...realBody, updatedAt: 9e15, hostKeys: evilKeys }), true);
    for (let t = 0; t < 60 && bus.retainedCache.get(TP.state(code))?.updatedAt !== 9e15; t++) await sleep(100);
    check('伪造的快照已发到公共主题', bus.retainedCache.get(TP.state(code))?.updatedAt === 9e15);

    await host.click('#start');
    await phaseIs(host, '暗夜', 20000);
    await phaseIs(friend, '暗夜', 20000);
    check('伪造的高 updatedAt 快照之后，朋友照常收到房主的新快照', true);
    check('朋友只看到自己的身份', /阵营/.test(await friend.text('#identityBody')) && (await friend.eval(`[...document.querySelectorAll('.seat:not(.me) .seatstatus')].every(s => !/阵营|镇民|爪牙|恶魔/.test(s.textContent))`)));
    await sleep(800);
    const snap = bus.retainedCache.get(TP.state(code));
    const raw = JSON.stringify(snap);
    const hostToken = await host.token();
    const friendToken = await friend.token();
    check('broker 上的快照里没有任何令牌', !raw.includes(hostToken) && !raw.includes(friendToken));
    // 私密消息的固定开头：身份告知、恶魔/爪牙首夜信息（公开日志里有一句"查看右侧你的秘密身份与首夜指引"，不算）。
    const PRIVATE = /你的秘密身份是【|【恶魔首夜信息】|【爪牙首夜信息】/;
    const leakedLogs = (snap.logs || []).filter(l => l.kind === 'private' || l.kind === 'whisper' || PRIVATE.test(l.text || ''));
    check('快照的公开日志里没有私密日志', !leakedLogs.length && !PRIVATE.test(raw), JSON.stringify(leakedLogs[0] || '').slice(0, 200));
    const lens = snap.seats.filter(s => s.sealed).map(s => s.sealed.length);
    check(`各座位的加密包等长（${lens.length} 个）`, lens.length >= 2 && new Set(lens).size === 1, [...new Set(lens)].join(', '));
    await doNight(host);
    await doNight(friend);
    await phaseIs(friend, '白天', 25000);
    check('云同步下首夜结算完成，朋友进入白天', true);
    await friend.click('#leaveRoomBtn');
    await friend.waitFor('currentCode === null && room === null', '云客座退出房间');
    await host.waitFor(`loadLocal(${JSON.stringify(code)}).seats.filter(s => s.occupantType === 'human').length === 1`, '房主收到云客座离房命令');
    check('云客座点击离房后，房主将离席玩家交给 AI 托管', true);
    const opened = await Promise.all(stolen.map(p => openCommand(attacker.cloudKeys.ecdh.priv, p)));
    check(`伪造快照骗不走令牌：旁听者收集到 ${stolen.length} 个命令包，一个也解不开`, stolen.length > 0 && opened.every(x => x === null) && !JSON.stringify(stolen).includes(friendToken));
    await tokensNotInUrls(pages);
  } finally {
    for (const p of pages) check(`${p.name}：没有脚本错误或资源加载失败`, !p.errors.length, p.errors.slice(0, 3).join(' | '));
    evil.close();
    bus.close();
    await broker.close();
  }
}

// ───────────────────────── 入口 ─────────────────────────

const browser = await launch();
console.log(`浏览器：${browser.exe}`);
try {
  if (ONLY.includes('server')) await serverMode(browser.cdp).catch(e => check('服务端模式走完', false, e.message));
  if (ONLY.includes('bmr')) await bmrMode(browser.cdp).catch(e => check('黯月初升模式走完', false, e.message));
  if (ONLY.includes('snv')) await snvMode(browser.cdp).catch(e => check('梦殒春宵模式走完', false, e.message));
  if (ONLY.includes('single')) await singleMode(browser.cdp).catch(e => check('单文件模式走完', false, e.message));
  if (ONLY.includes('cloud')) await cloudMode(browser.cdp).catch(e => check('跨网云模式走完', false, e.message));
} finally {
  await browser.close();
}
const bad = results.filter(r => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 项通过`);
process.exit(bad.length || !results.length ? 1 : 0);
