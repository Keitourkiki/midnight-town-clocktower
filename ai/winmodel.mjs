// 实时胜率模型：局势特征与逻辑回归系数。

import { clamp01, logistic } from './math.mjs';
import { ONGOING_INFO } from './strength.mjs';
import { roleAlign } from '../rules/registry.mjs';

function isHealthyIn(room, i, roles) {
  if (roles[i] === 'drunk') return false;
  if (room.stPoison != null && room.stPoison === i) return false;
  const p = room.poisonedBy;
  const active = room.poisoned != null && (p == null || (room.seats[p]?.alive && roles[p] === 'poisoner'));
  return !(active && room.poisoned === i);
}

// 实时局势特征。系数 WIN_COEF 由 scripts/calibrate.mjs 用自对局结果拟合（带方向约束的逻辑回归）。
export const WIN_FEATURES = [
  'bias', 'logitDemonBelief', 'executionsLeft', 'goodMinusEvil', 'infoAlive',
  'scarlet', 'slayer', 'saint', 'mayor', 'soldier', 'monk', 'poisoner', 'spy',
  'beliefXlate', 'aliveCount', 'day',
  'aiGoodShare', 'aiEvilShare', 'infoPendingTonight', 'aliveFour', 'deadEvil', 'drunkInfo',
  // 大局修正 max(0, 人数 − 7)：自对局里 7 人局校准良好，10 人、13 人局模型系统性高估善良，开局时最明显（约 10 个百分点），
  // 而大多数裁定恰好发生在首夜。bigGame 全程生效，bigEarly 只在第一天（含首夜）生效。
  'bigGame', 'bigEarly'
];
// 由 scripts/calibrate.mjs --sim 1650 拟合（牛顿法，每局总权重 1，按整局分组 5 折交叉验证 Brier 0.186；第三轮改推理模型、加大局修正后重拟合）。
// aiGoodShare/aiEvilShare 在自对局里恒为 0、无法拟合，沿用旧版按经验设定的值；真实对局积累后由 --records 校准。
// logitDemonBelief 偏大：模拟玩家完全按公开推断投票，真人还会用线下分享的私密信息，真实数据会把它往下修。
export const WIN_COEF = [-0.13, 2.82, 0, 0.32, 0.37, -0.68, 0.38, -0.32, 0.26, 0.23, 0, -0.08, 0, 1.08, -0.16, -0.1, -2.2, 0, 0.13, 0, 0, 0, 0.04, -0.05];

export function stateFeatures(room, roles, alive, demonSeat, pTrue, pendingInfo = 0) {
  const aliveIdx = roles.map((_, i) => i).filter(i => alive[i]);
  const A = aliveIdx.length;
  if (demonSeat === -1) return { terminal: 0.98 };
  if (A <= 2) return { terminal: 0.02 };

  const good = aliveIdx.filter(i => roleAlign(roles[i]) === 'good');
  const evilAlive = aliveIdx.filter(i => roleAlign(roles[i]) === 'evil');
  const human = i => room.seats[i]?.occupantType === 'human';
  const appRole = i => (roles[i] === 'drunk' ? room.seats[i]?.drunkAs : roles[i]);
  const has = (r, need = () => true) => (aliveIdx.some(i => roles[i] === r && need(i)) ? 1 : 0);
  const healthy = i => isHealthyIn(room, i, roles);
  const pt = Math.min(0.99, Math.max(0.01, pTrue));
  const logitBelief = Math.log(pt / (1 - pt)) - Math.log(1 / (A - 1)); // 相对"完全没线索"的程度
  const execLeft = Math.floor((A - 1) / 2);
  const x = [
    1,
    logitBelief,
    execLeft,
    good.length - evilAlive.length,
    good.filter(i => ONGOING_INFO.has(appRole(i)) && roles[i] !== 'drunk' && human(i)).length,
    has('scarlet') && A >= 5 ? 1 : 0,
    aliveIdx.some(i => roles[i] === 'slayer' && !room.seats[i]?.slayerUsed && human(i)) ? 1 : 0,
    has('saint'),
    has('mayor', healthy),
    has('soldier', healthy),
    has('monk'),
    has('poisoner'),
    has('spy'),
    logitBelief / Math.max(1, execLeft), // 处决机会越少，锁定恶魔越关键
    A,
    room.day || 0,
    good.length ? good.filter(i => !human(i)).length / good.length : 0,
    evilAlive.length ? evilAlive.filter(i => !human(i)).length / evilAlive.length : 0,
    pendingInfo,
    A === 4 ? 1 : 0,
    roles.filter((r, i) => !alive[i] && roleAlign(r) === 'evil').length,
    aliveIdx.some(i => roles[i] === 'drunk' && ONGOING_INFO.has(room.seats[i]?.drunkAs) && human(i)) ? 1 : 0,
    Math.max(0, roles.length - 7),
    (room.day || 0) <= 1 ? Math.max(0, roles.length - 7) : 0
  ];
  return { x, shift: 0 };
}

export function winChance(room, roles, alive, demonSeat, pTrue, pendingInfo) {
  const f = stateFeatures(room, roles, alive, demonSeat, pTrue, pendingInfo);
  if (f.terminal != null) return f.terminal;
  const z = f.x.reduce((a, v, k) => a + v * (WIN_COEF[k] || 0), 0) + f.shift;
  return clamp01(logistic(z));
}

// 今夜还没送达的真人信息条数（由引擎在夜晚结算时维护），黎明后为 0。
export const pendingInfoOf = room => (room.night && Number(room.night.pendingInfo)) || 0;
