// 实时胜率模型：局势特征与逻辑回归系数。

import { clamp01, logistic } from './math.mjs';
import { ONGOING_INFO } from './strength.mjs';
import { roleAlign } from '../rules/registry.mjs';
import { drunkIn, poisonedIn } from '../rules/reminders.mjs';
import { editionOf } from '../rules/registry.mjs';
import { modelVariant } from './model.mjs';

// 假设的角色数组下某座位是否健康：投毒者换了角色（例如传位成小恶魔）时，他的毒按假设失效。
function isHealthyIn(room, i, roles) {
  return roles[i] !== 'drunk' && !drunkIn(room, i, roles) && !poisonedIn(room, i, roles) && !editionOf(room).extraPoisoned?.(room, i);
}

// 实时局势特征。系数 WIN_COEF 由 scripts/calibrate.mjs 用自对局结果拟合（带方向约束的逻辑回归）。
export const WIN_FEATURES = [
  'bias', 'logitDemonBelief', 'executionsLeft', 'goodMinusEvil', 'infoAlive',
  'scarlet', 'slayer', 'saint', 'mayor', 'soldier', 'monk', 'poisoner', 'spy',
  'beliefXlate', 'aliveCount', 'day',
  'aiGoodShare', 'aiEvilShare', 'infoPendingTonight', 'aliveFour', 'deadEvil', 'drunkInfo',
  // 大局修正 max(0, 人数 − 7)：自对局里 7 人局校准良好，10 人、13 人局模型系统性高估善良，开局时最明显（约 10 个百分点），
  // 而大多数裁定恰好发生在首夜。bigGame 全程生效，bigEarly 只在第一天（含首夜）生效。
  'bigGame', 'bigEarly',
  // v2：人数（按人数分组时用来选系数，也作为组内的线性项）与开局强度 z 分（发身份时由配板评估算出，记在 room.setupZ）。
  'seats', 'setupZ',
  // v2：第一天、第二天的截距。按局等权拟合时，样本大多来自第四天以后（大局尤甚），只靠线性的 day 项，
  // v1 系数在开局和前两天普遍高估善良 7–15 个百分点（docs/baseline/tb-v1.md 的第一天预测偏差）。
  'd1', 'd2'
];
// 由 scripts/calibrate.mjs --sim 1650 拟合（牛顿法，每局总权重 1，按整局分组 5 折交叉验证 Brier 0.186；第三轮改推理模型、加大局修正后重拟合）。
// aiGoodShare/aiEvilShare 在自对局里恒为 0、无法拟合，沿用旧版按经验设定的值；真实对局积累后由 --records 校准。
// logitDemonBelief 偏大：模拟玩家完全按公开推断投票，真人还会用线下分享的私密信息，真实数据会把它往下修。
export const WIN_COEF = [-0.13, 2.82, 0, 0.32, 0.37, -0.68, 0.38, -0.32, 0.26, 0.23, 0, -0.08, 0, 1.08, -0.16, -0.1, -2.2, 0, 0.13, 0, 0, 0, 0.04, -0.05];

/**
 * v2：按人数分组的系数（5–6 / 7–9 / 10–15 人）。由 scripts/calibrate.mjs --grouped 拟合：各组共享一组系数，
 * 组内的偏离向共享值收缩（交叉验证选收缩强度），小局、大局不再共用一条直线。
 * 拟合：calibrate --sim 3300 --seed p2a --group-lambda 50（v2 推理模型下的自对局，样本按每局每天等权）。
 * aiGoodShare / aiEvilShare 在自对局里无法拟合，沿用 v1 的值。
 */
export const WIN_GROUPS = [['small', 5, 6], ['mid', 7, 9], ['big', 10, 15]];
export const WIN_COEF_V2 = {
  small: [-0.21, 2.59, 0.06, 0.34, 0.21, -0.05, 0.18, -0.14, 0.12, -0.04, -0.05, -0.11, -0.07, 0.87, 0.28, -0.15, -2.2, 0, 0.05, 0.26, -0.19, 0.06, -0.04, -0.05, -0.36, 0.15, -0.25, 0.06],
  mid: [-0.14, 2.7, -0.02, 0.15, 0.47, -0.18, 0.27, -0.15, 0.07, 0.01, -0.01, -0.04, 0.03, 0.84, 0.12, -0.04, -2.2, 0, 0.09, 0.2, -0.05, 0.17, -0.09, -0.11, -0.19, 0.07, -0.16, -0.04],
  big: [-0.12, 2.8, -0.19, 0.35, 0.36, -0.52, 0.08, -0.31, 0.09, -0.04, -0.14, -0.09, 0.01, 0.88, -0.07, -0.03, -2.2, 0, 0.09, 0.2, 0.1, -0.19, 0, -0.01, -0.02, 0.06, -0.05, 0.01]
};

export const winGroupOf = seats => (WIN_GROUPS.find(([, lo, hi]) => seats >= lo && seats <= hi) || WIN_GROUPS[WIN_GROUPS.length - 1])[0];

/** 某人数下实际使用的系数（随模型版本）。 */
export function winCoefFor(seats) {
  return modelVariant().coef === 'v1' ? WIN_COEF : WIN_COEF_V2[winGroupOf(seats)];
}

/** 房间所用的胜率模型：剧本自己的（梦殒春宵）或暗流涌动的。 */
const winModelOf = room => editionOf(room).winModel || null;

/** 房间的胜率特征名（对局记录与校准使用）。 */
export const winFeaturesOf = room => winModelOf(room)?.names ?? WIN_FEATURES;

/** extra：剧本模型需要的额外输入（梦殒春宵：公开视角下恶魔是涡流的概率、裁量假设里将要醉/毒的座位）；暗流涌动不用。 */
export function stateFeatures(room, roles, alive, demonSeat, pTrue, pendingInfo = 0, extra = null) {
  const wm = winModelOf(room);
  if (wm) return wm.features(room, roles, alive, demonSeat, pTrue, pendingInfo, extra);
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
    (room.day || 0) <= 1 ? Math.max(0, roles.length - 7) : 0,
    roles.length,
    Number(room.setupZ) || 0,
    (room.day || 0) <= 1 ? 1 : 0,
    room.day === 2 ? 1 : 0
  ];
  return { x, shift: 0 };
}

export function winChance(room, roles, alive, demonSeat, pTrue, pendingInfo, extra = null) {
  const f = stateFeatures(room, roles, alive, demonSeat, pTrue, pendingInfo, extra);
  if (f.terminal != null) return f.terminal;
  const coef = winModelOf(room)?.coefFor(roles.length) ?? winCoefFor(roles.length);
  const z = f.x.reduce((a, v, k) => a + v * (coef[k] || 0), 0) + f.shift;
  return clamp01(logistic(z));
}

// 今夜还没送达的真人信息条数（由引擎在夜晚结算时维护），黎明后为 0。
export const pendingInfoOf = room => (room.night && Number(room.night.pendingInfo)) || 0;
