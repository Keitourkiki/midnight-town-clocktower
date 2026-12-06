// 随机源：生产环境用加密安全随机数；测试、自对局与黄金对照可注入带种子的随机流。

// ── 随机源与时钟 ──
// 生产环境始终用加密安全的随机数与系统时钟。测试、自对局与"黄金对照"可以注入带种子的随机源和假时钟，
// 让同一份代码、同一个种子得到逐步相同的对局（这些设置函数只在进程内可调，网络请求够不到）。
//
// 随机数按用途分成四条流，可以分别注入。这样改动一处的随机数用量，不会连带打乱其他用途的随机序列：
//   setup —— 开局配板、落座、酒鬼假身份、红鲱鱼、伪装、目标偏移
//   rule  —— 夜间候选里的随机部分、裁定抽取、掩护世界、白天即时裁定、说书人工具里的随机补全
//   misc  —— AI 补位玩家的行动与投票、闲聊、私聊回复、夜晚时长抖动
//   id    —— 日志、待裁定项、接管申请、对局记录、房间号等编号
// 没有单独注入的流用 setRandomSource 设的总随机源；都没设时用加密随机数。
// 玩家令牌、档案号等凭据只用 secureRand，永远不可注入。
let randomSource = null;
const streamSource = { setup: null, rule: null, misc: null, id: null };

/** 注入总随机源（返回 [0,1) 的函数），四条流都用它；传 null 恢复加密随机数。只供测试与离线脚本使用。 */
export function setRandomSource(fn) {
  randomSource = typeof fn === 'function' ? fn : null;
}

/** 分别注入四条随机流：{ setup, rule, misc, id }，缺省的流退回总随机源；传 null 全部清除。只供测试与离线脚本使用。 */
export function setRandomStreams(map) {
  for (const k of Object.keys(streamSource)) streamSource[k] = typeof map?.[k] === 'function' ? map[k] : null;
}

/** 带种子的伪随机数（sfc32，种子可以是任意字符串）。精度与 cryptoRand 相同：u32 / 2^32。 */
export function seededRandom(seed) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) {
    const k = s.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  let a = (h1 ^ h2 ^ h3 ^ h4) >>> 0, b = (h2 ^ h1) >>> 0, c = (h3 ^ h1) >>> 0, d = (h4 ^ h1) >>> 0;
  const next = () => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) >>> 0;
    return t / 4294967296;
  };
  for (let i = 0; i < 12; i++) next(); // 丢掉前几个输出，让相近的种子充分分开
  return next;
}

/** 不可注入的加密随机数 [0,1)。凭据只用它。 */
export function secureRand() {
  try {
    const u = new Uint32Array(1);
    globalThis.crypto.getRandomValues(u);
    return u[0] / 4294967296;
  } catch {
    return Math.random();
  }
}

/** 通用随机数（未归入某条流的调用）。 */
export function cryptoRand() {
  return randomSource ? randomSource() : secureRand();
}

const drawStream = k => (streamSource[k] || randomSource || secureRand)();
export const setupRand = () => drawStream('setup');
export const ruleRand = () => drawStream('rule');
export const miscRand = () => drawStream('misc');
export const idRand = () => drawStream('id');

export function shuffle(arr, rand = cryptoRand) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function pick(arr, rand = cryptoRand) {
  return arr.length ? arr[Math.floor(rand() * arr.length)] : undefined;
}
