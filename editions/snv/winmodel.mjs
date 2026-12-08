// 梦殒春宵的实时胜率模型：局势特征与逻辑回归系数（ai/winmodel.mjs 按剧本调用）。
// 系数由 `node scripts/calibrate.mjs --edition snv --sim N` 用自对局拟合，按人数分 5–6 / 7–9 / 10–15 三组（组内向共享值收缩）。
// 特征里与暗流涌动同名的项含义相同；剧本特有的项：
//   vortox        存活且健康的涡流（每天必须处决、镇民信息全假）；vortoxBelief 公开视角下"恶魔是涡流"的概率
//   nodashii / fanggu / vigormortis  对应恶魔存活（方古：还没跳过、场上还有存活的外来者）
//   twinBlock     镜像双子都存活且能力生效（善良无法获胜）；minionAbilities 仍持有能力的爪牙数
//   sweetheart / klutz / sage / snakecharmer  对应角色存活（心上人还没触发；舞蛇人健康且是真人）
//   infoAlive / sickInfo  存活真人善良里持续产出信息、健康 / 醉毒的人数（sickInfo 含裁量假设里"将要醉/毒"的人）
//   extraDemons   存活恶魔多于一个（麻脸巫婆造出的）

import { roleAlign, roleTeam } from '../../rules/registry.mjs';
import { drunkIn, poisonedIn } from '../../rules/reminders.mjs';
import { snvExtraPoisoned, twinActive, twinPair } from './common.mjs';

export const SNV_WIN_FEATURES = [
  'bias', 'logitDemonBelief', 'executionsLeft', 'goodMinusEvil', 'infoAlive', 'beliefXlate', 'aliveCount', 'day', 'd1', 'd2',
  'seats', 'setupZ', 'infoPendingTonight', 'aliveFour', 'deadEvil',
  'vortox', 'vortoxBelief', 'nodashii', 'fanggu', 'vigormortis', 'twinBlock', 'minionAbilities',
  'sweetheart', 'klutz', 'sage', 'snakecharmer', 'sickInfo', 'extraDemons'
];

/** 拟合时的方向约束（scripts/calibrate.mjs）：+1 只能为正、−1 只能为负、0 不限。 */
export const SNV_WIN_SIGN = {
  logitDemonBelief: 1, executionsLeft: 1, goodMinusEvil: 1, infoAlive: 1, beliefXlate: 1, setupZ: 1, infoPendingTonight: 1, deadEvil: 1,
  vortox: -1, nodashii: -1, fanggu: -1, vigormortis: -1, twinBlock: -1, minionAbilities: -1, sweetheart: -1, klutz: -1, sage: 1,
  snakecharmer: 1, sickInfo: -1, extraDemons: -1, aliveFour: -1
};

/** 持续产出信息的能力（存活时每晚或每天都有新信息）。 */
export const SNV_ONGOING_INFO = new Set(['dreamer', 'mathematician', 'flowergirl', 'towncrier', 'oracle', 'savant', 'snakecharmer', 'juggler']);

// 由 scripts/calibrate.mjs --edition snv --sim 4400 --seed snvv3a 拟合（分组 λ=2；按整局分组的 5 折交叉验证 Brier 0.2076，拟合前 0.2102，配对差值 95% 区间 −0.00478 ~ −0.00059）。
// 独立种子 snvv3a→snvv3b 的复验没有证明重拟合更稳（分组差值 95% 区间 −0.0023 ~ +0.00164），所以保留这组已验证系数，避免追逐单批噪声。
export const SNV_WIN_COEF = {
  small: [-0.22, 1.84, 0.37, 0, 0.02, 0.97, 0.55, -0.51, -0.44, 0.49, -0.36, 0.07, -0.08, 0.33, -0.58, -0.08, 0.06, -0.35, -0.03, 0.04, 0, -0.41, 0.04, -0.35, -0.07, -0.37, 0.12, -0.05],
  mid: [-0.09, 2.79, -0.1, 0.05, 0.02, 0.48, 0.47, -0.16, -0.86, -0.25, -0.28, 0.32, -0.1, 0.18, 0.12, 0.17, 0.42, -0.06, 0.07, 0.1, 0.06, 0.08, 0, -0.03, 0.1, -0.29, 0.18, 0.3],
  big: [-0.14, 2.29, -0.2, 0.28, 0.03, -0.17, 0.06, -0.04, -0.31, -0.13, 0, 0.24, -0.01, 0.03, -0.27, -0.52, 0.02, -0.38, -0.32, -0.44, 0.49, 0.07, -0.17, -0.19, 0.14, -0.52, 0.03, -0.19]
};

const SNV_WIN_GROUPS = [['small', 5, 6], ['mid', 7, 9], ['big', 10, 15]];
export const snvWinGroupOf = n => (SNV_WIN_GROUPS.find(([, lo, hi]) => n >= lo && n <= hi) || SNV_WIN_GROUPS[2])[0];
export const snvWinCoefFor = n => SNV_WIN_COEF[snvWinGroupOf(n)];

/** 假设的角色数组下某座位是否健康（与 ai/winmodel.mjs 相同的近似；诺-达鲺的毒按当前魔典）。 */
function snvHealthyIn(room, i, roles) {
  return !drunkIn(room, i, roles) && !poisonedIn(room, i, roles) && !snvExtraPoisoned(room, i);
}

/**
 * extra（ai/evaluate.mjs 传入）：vortoxP 公开视角下恶魔是涡流的概率；sick 裁量假设里将要醉/毒的座位（心上人、亡骨魔的毒）。
 */
export function snvStateFeatures(room, roles, alive, demonSeat, pTrue, pendingInfo = 0, extra = null) {
  const aliveIdx = roles.map((_, i) => i).filter(i => alive[i]);
  const A = aliveIdx.length;
  const pair = twinPair(room);
  const twinBlock = Boolean(pair && alive[pair.holder] && alive[pair.other] && twinActive(room));
  if (demonSeat === -1) return { terminal: twinBlock ? 0.6 : 0.98 };
  if (A <= 2) return { terminal: 0.02 };

  const alignAt = i => (room.seats[i]?.role === roles[i] ? room.seats[i].align ?? roleAlign(roles[i]) : roleAlign(roles[i]));
  const good = aliveIdx.filter(i => alignAt(i) === 'good');
  const evilAlive = aliveIdx.filter(i => alignAt(i) === 'evil');
  const human = i => room.seats[i]?.occupantType === 'human';
  const sick = new Set(extra?.sick || []);
  const healthy = i => !sick.has(i) && snvHealthyIn(room, i, roles);
  const abilityAt = i => (room.seats[i]?.role === roles[i] ? room.seats[i].ability ?? roles[i] : roles[i]);
  const has = (r, need = () => true) => (aliveIdx.some(i => roles[i] === r && need(i)) ? 1 : 0);
  const pt = Math.min(0.99, Math.max(0.01, pTrue));
  const logitBelief = Math.log(pt / (1 - pt)) - Math.log(1 / (A - 1));
  const execLeft = Math.floor((A - 1) / 2);
  const infoSeats = good.filter(i => human(i) && SNV_ONGOING_INFO.has(abilityAt(i)));
  const keeps = i => alive[i] || room.seats[i]?.keepsAbility;
  const minions = roles.map((r, i) => i).filter(i => roleTeam(roles[i]) === 'minion' && keeps(i)).length;
  const demons = aliveIdx.filter(i => roleTeam(roles[i]) === 'demon').length;
  const x = [
    1,
    logitBelief,
    execLeft,
    good.length - evilAlive.length,
    infoSeats.filter(healthy).length,
    logitBelief / Math.max(1, execLeft),
    A,
    room.day || 0,
    (room.day || 0) <= 1 ? 1 : 0,
    room.day === 2 ? 1 : 0,
    roles.length,
    Number(room.setupZ) || 0,
    pendingInfo,
    A === 4 ? 1 : 0,
    roles.filter((r, i) => !alive[i] && alignAt(i) === 'evil').length,
    has('vortox', healthy),
    Number(extra?.vortoxP) || 0,
    has('nodashii', healthy),
    has('fanggu', () => !room.fangguJumped && aliveIdx.some(j => roleTeam(roles[j]) === 'outsider')),
    has('vigormortis'),
    twinBlock ? 1 : 0,
    minions,
    has('sweetheart', () => !room.sweetheartDied),
    has('klutz'),
    has('sage'),
    has('snakecharmer', i => human(i) && healthy(i)),
    infoSeats.filter(i => !healthy(i)).length,
    Math.max(0, demons - 1)
  ];
  return { x, shift: 0 };
}

export const SNV_WIN_MODEL = { names: SNV_WIN_FEATURES, features: snvStateFeatures, coefFor: snvWinCoefFor, sign: SNV_WIN_SIGN, groupOf: snvWinGroupOf };
