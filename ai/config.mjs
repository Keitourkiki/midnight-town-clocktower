// AI 说书人的风格配置：模式（目标胜率）、强度（温度）、白天即时裁定的预设。

// ───────────────────────── 配置 ─────────────────────────

export const ST_MODES = {
  balanced: { label: '平衡局 · 目标五五开', target: 0.5 },
  newbie:   { label: '新手友好 · 略偏善良', target: 0.6 },
  hard:     { label: '高难挑战 · 略偏邪恶', target: 0.4 },
  random:   { label: '纯随机 · 说书人不干预', target: null }
};

export const ST_INTENSITIES = [
  { value: 0.4, label: '轻度干预' },
  { value: 0.7, label: '标准干预' },
  { value: 1, label: '强力干预' }
];

// 白天的即时裁定不能停下来等说书人（停顿本身会泄露"目标是陌客/提名者是间谍"），
// 所以由真人说书人预先设定：ai = 交给 AI 按局势决定，yes / no = 固定登记 / 不登记。
const RULING_VALUES = ['ai', 'yes', 'no'];

// pause：真人说书人在哪些夜间步骤暂停。branch = 只在有实质分歧（多个候选或醉/毒）时停；all = 每条信息都停。
// seating：ai = 按局势决定谁拿哪个身份；random = 官方流程，配板后随机落座。
// rotation：是否按玩家历史做身份/阵营轮换（固定车队可关闭，避免"连当三把好人这把必是邪恶"的场外推理）。
export function normalizeStConfig(cfg) {
  const mode = cfg && ST_MODES[cfg.mode] ? cfg.mode : 'balanced';
  const n = Number(cfg?.intensity);
  const intensity = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.7;
  const r = cfg?.rulings || {};
  const ruling = v => (RULING_VALUES.includes(v) ? v : 'ai');
  return {
    mode,
    intensity,
    rulings: { recluseSlayer: ruling(r.recluseSlayer), spyVirgin: ruling(r.spyVirgin),
      ...(r.pacifist != null ? { pacifist: ruling(r.pacifist) } : {}) },
    pause: cfg?.pause === 'all' ? 'all' : 'branch',
    seating: cfg?.seating === 'random' ? 'random' : 'ai',
    rotation: cfg?.rotation !== false
  };
}

export function targetOf(cfg) {
  return ST_MODES[cfg.mode].target;
}

/** 本局的实际目标：风格目标 + 开局抽出的隐藏偏移。配板与夜间裁定使用同一个目标，避免开局先按五五开、入夜又突然朝另一边纠偏。 */
export function targetWithJitter(cfg, jitter = 0) {
  const base = targetOf(cfg);
  if (base == null) return null;
  return Math.max(0.25, Math.min(0.75, base + (Number(jitter) || 0)));
}

// 强度越高越接近"总选最优"；保留随机性，避免玩家从信息好坏反推局势。
export function temperatureOf(cfg) {
  return 0.004 + 0.06 * (1 - cfg.intensity);
}

export function nearestKey(table, x) {
  const keys = Object.keys(table || {}).map(Number);
  if (!keys.length) return null;
  return table[keys.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a))];
}
