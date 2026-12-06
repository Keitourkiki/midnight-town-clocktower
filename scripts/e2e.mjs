// 浏览器端到端（零依赖，需要 Node 22+ 的全局 WebSocket）：用本机 Chrome / Edge 的无头模式，经 Chrome DevTools Protocol 驱动真实页面。
//
//   node scripts/e2e.mjs                       # 服务端、单文件、跨网云三种模式
//   node scripts/e2e.mjs --only server,cloud   # 只跑其中几种（server / single / cloud）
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
import { MqttRoomBus, cloudTopics } from '../cloud.mjs';
import { staleOutputs } from './build.mjs';
import { miniBroker } from './lib/mini-broker.mjs';

if (typeof WebSocket !== 'function') {
  console.error('端到端脚本需要 Node 22+（内置 WebSocket）');
  process.exit(2);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_FILE = path.join(ROOT, 'test', 'golden', 'ui-v1.json');
const MODES = ['server', 'single', 'cloud'];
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

async function launch() {
  const exe = findBrowser();
  if (!exe) throw new Error('没有找到 Chrome / Edge，请设置 CHROME_PATH');
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-e2e-chrome-'));
  const proc = spawn(exe, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${userDir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--mute-audio',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1', 'about:blank'
  ], { stdio: 'ignore' });
  const cleanup = async () => {
    try { proc.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
  };
  try {
    const portFile = path.join(userDir, 'DevToolsActivePort');
    for (let t = 0; t < 150 && !fs.existsSync(portFile); t++) await sleep(100);
    if (!fs.existsSync(portFile)) throw new Error('浏览器没有打开调试端口');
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
    throw e;
  }
}

const newContext = async cdp => (await cdp.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId;

// 这些请求失败是预期的：探测服务端是否存在、被屏蔽的公共 broker、图标。
const EXPECTED_FAIL = [/\/api\/health$/, /^https?:\/\/localhost:3000\//, /emqx\.io/, /favicon\.ico$/];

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
  if (initScript) await send('Page.addScriptToEvaluateOnNewDocument', { source: initScript });
  page.eval = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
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
  const pages = [];
  try {
    const host = await openPage(cdp, await newContext(cdp), '云·房主', { initScript });
    pages.push(host);
    await host.goto(url);
    await host.waitFor(`/云|在线|已连接/.test(document.getElementById('connText')?.textContent || '')`, '房主连上 broker', 15000).catch(() => {});
    await host.setValue('#playerName', '云房主');
    await host.setValue('#createSeatCountSelect', '7');
    await host.click('#createRoomBtn');
    const code = (await host.waitFor(`(document.getElementById('roomCodeDisplay')?.textContent || '').trim().match(/^[A-Z0-9]{6}$/)?.[0]`, '浏览器房主建房', 25000)).trim();
    check(`浏览器房主建房并发布到 broker（${code}）`, Boolean(code));
    bus.subscribe(TP.state(code), () => {});
    const snap0 = await (async () => { for (let t = 0; t < 120; t++) { const s = bus.retainedCache.get(TP.state(code)); if (s) return s; await sleep(100); } return null; })();
    check('broker 上有签名的房间快照', Boolean(snap0?.sig));
    const fp = await host.eval(`keyFingerprint(loadLocal(${JSON.stringify(code)}).cloudKeys.sign.pub)`);

    const friend = await openPage(cdp, await newContext(cdp), '云·朋友', { initScript });
    pages.push(friend);
    await friend.goto(`${url}?room=${code}#h=${fp}`);
    await friend.waitFor(`/号玩家位/.test(document.getElementById('mySeatDisplay')?.textContent || '')`, '朋友经邀请链接入座', 25000);
    check('朋友通过带指纹的邀请链接加入', (await friend.mySeat()) > 0);
    await host.waitFor(`(document.getElementById('humanCountDisplay')?.textContent || '').startsWith('2 真人')`, '房主看到朋友入座', 15000);

    await host.click('#start');
    await phaseIs(host, '暗夜', 20000);
    await phaseIs(friend, '暗夜', 20000);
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
    await tokensNotInUrls(pages);
  } finally {
    for (const p of pages) check(`${p.name}：没有脚本错误或资源加载失败`, !p.errors.length, p.errors.slice(0, 3).join(' | '));
    bus.close();
    await broker.close();
  }
}

// ───────────────────────── 入口 ─────────────────────────

const browser = await launch();
console.log(`浏览器：${browser.exe}`);
try {
  if (ONLY.includes('server')) await serverMode(browser.cdp).catch(e => check('服务端模式走完', false, e.message));
  if (ONLY.includes('single')) await singleMode(browser.cdp).catch(e => check('单文件模式走完', false, e.message));
  if (ONLY.includes('cloud')) await cloudMode(browser.cdp).catch(e => check('跨网云模式走完', false, e.message));
} finally {
  await browser.close();
}
const bad = results.filter(r => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 项通过`);
process.exit(bad.length || !results.length ? 1 : 0);
