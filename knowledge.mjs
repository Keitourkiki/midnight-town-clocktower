// AI 说书人的"社区经验"：所有可由人调整的先验知识都集中在这里。
// 服务端、浏览器、单文件版共用。修改后运行 `npm test` 与 `npm run build`。
//
// 来源标记：
//   ai   = 初始估计（由开发时的经验给出，尚未经社区或真实对局验证）
//   sim  = 由 scripts/calibrate.mjs 的自对局拟合
//   real = 由真实对局记录拟合（scripts/calibrate.mjs --records）
//   community = 社区经验（由你或你的玩家群提供）
// 填写方法见 docs/社区经验与真实数据.md。

export const KNOWLEDGE = {
  version: '2026-12-ai-3',

  // ── 1. 角色强度 ──
  // 善良：镇民为正、外来者为负（对善良的拖累）；邪恶：爪牙/恶魔为正（邪恶阵营的强度）。单位是"分"，约 1 分 ≈ 一个普通镇民的 1/4。
  // 可以写成一个数，也可以按人数写成 { 5: x, 7: y, 10: z, 13: w }，中间人数线性插值。
  roleStrength: {
    washerwoman: 3,
    librarian: 3,
    investigator: 4,
    chef: 4,
    empath: 5.5,
    fortune: { 5: 6.5, 7: 6, 10: 6, 13: 5.5 },
    undertaker: 4.5,
    monk: 4.5,
    ravenkeeper: 4,
    virgin: { 5: 4.5, 7: 4, 13: 3.5 },
    slayer: { 5: 6, 7: 5.5, 10: 5, 13: 4.5 },
    soldier: 3.5,
    mayor: { 5: 5, 7: 4.5, 13: 4 },
    butler: -0.5,
    drunk: -2,
    recluse: -1,
    saint: -1.5,
    poisoner: 6.5,
    spy: 5,
    scarlet: { 5: 4, 7: 5, 10: 5.5, 13: 6 },
    baron: 3,
    imp: 8
  },
  roleStrengthSource: 'ai',

  // 角色强度写成单个数时，外来者/爪牙按人数放大：人少时每个外来者、爪牙影响更大（每少 1 人 +x）。
  sizeScaling: { outsider: 0.05, minion: 0.03 },

  // 善良能力的边际递减：第 k 强的正向善良角色乘以 decay^k（信息会互相印证，第 5 个镇民的增益小于第 1 个）。
  goodDiminishing: 0.8,

  // ── 2. 角色组合 ──
  // 两个角色同时在场时对"善良强度分"的额外修正（负数 = 对邪恶有利）。
  synergy: [
    { roles: ['recluse', 'fortune'], value: -0.6, note: '陌客可能被占卜成恶魔', source: 'ai' },
    { roles: ['recluse', 'investigator'], value: -0.4, note: '陌客可能被查成爪牙', source: 'ai' },
    { roles: ['recluse', 'slayer'], value: -0.3, note: '猎手可能把枪浪费在陌客身上', source: 'ai' },
    { roles: ['spy', 'washerwoman'], value: -0.3, note: '间谍可被登记为镇民', source: 'ai' },
    { roles: ['spy', 'undertaker'], value: -0.3, note: '间谍死后可被登记为善良', source: 'ai' },
    { roles: ['spy', 'virgin'], value: -0.3, note: '间谍提名贞洁者可能"自证"为镇民', source: 'ai' },
    { roles: ['poisoner', 'fortune'], value: -0.5, note: '投毒者优先废掉每晚都有信息的角色', source: 'ai' },
    { roles: ['poisoner', 'empath'], value: -0.5, note: '同上', source: 'ai' },
    { roles: ['scarlet', 'slayer'], value: -0.5, note: '红唇女郎让猎手的一枪不再终结游戏', source: 'ai' },
    { roles: ['monk', 'soldier'], value: -0.4, note: '两个保护类角色收益重叠', source: 'ai' },
    { roles: ['empath', 'chef'], value: 0.3, note: '座位类信息互相印证', source: 'ai' },
    { roles: ['baron', 'drunk'], value: -0.4, note: '男爵带来的外来者里有酒鬼，信息位被污染', source: 'ai' },
    { roles: ['baron', 'saint'], value: -0.3, note: '外来者多时更难排除圣徒，误杀风险上升', source: 'ai' },
    { roles: ['baron', 'butler'], value: 0.2, note: '管家是男爵带来的最无害外来者', source: 'ai' },
    { roles: ['poisoner', 'drunk'], value: -0.4, note: '两个信息污染源叠加', source: 'ai' }
  ],

  // ── 3. 恶魔伪装 ──
  // 作为恶魔不在场伪装的好用程度 0–1（越高越不容易被验证穿）。
  bluffValue: {
    washerwoman: 0.6, librarian: 0.6, investigator: 0.5, chef: 0.6, empath: 0.5, fortune: 0.5, undertaker: 0.7,
    monk: 0.8, ravenkeeper: 0.8, virgin: 0.4, slayer: 0.3, soldier: 0.9, mayor: 0.7,
    butler: 0.6, recluse: 0.5, saint: 0.7
  },

  // ── 4. 开局胜率换算 ──
  // 善良胜率 = logistic(setupBias[人数] + setupSlope × 配板强度z分)。z 分相对同人数随机配板的分布。
  // setupBias 填你们群里各人数的历史倾向（正数 = 善良更容易赢）。例如善良胜率 45% → logit(0.45) ≈ -0.2。
  setupSlope: 1.2,
  setupBias: {},
  setupSource: 'ai',

  // ── 5. AI 补位玩家 ──
  // AI 补位玩家能发挥出该角色强度的几成。被动/结算型角色几乎不折损，依赖线下沟通的信息位几乎作废。
  aiSeatFactor: {
    washerwoman: 0.15, librarian: 0.15, investigator: 0.15, chef: 0.15, empath: 0.1, fortune: 0.1, undertaker: 0.1,
    ravenkeeper: 0.15, virgin: 0.3, slayer: 0.2, soldier: 0.85, mayor: 0.75, monk: 0.5,
    // 外来者强度是负数，系数越大拖累越大。AI 酒鬼不分享信息，"假信息污染全村"的那部分拖累几乎没有；
    // AI 圣徒不会开口说"别处决我"，更容易被误处决；陌客的错误登记与谁来坐无关。
    butler: 0.8, drunk: 0.35, recluse: 1, saint: 1.1,
    poisoner: 0.35, spy: 0.2, scarlet: 0.9, baron: 1, imp: 0.35
  },
  aiSeatFactorSource: 'ai',
  // 角色的"可玩性"0–1：有 AI 补位时尽量把高互动角色发给真人。
  activity: {
    washerwoman: 0.8, librarian: 0.8, investigator: 0.8, chef: 0.8, empath: 1, fortune: 1, undertaker: 0.9,
    ravenkeeper: 0.8, virgin: 0.6, slayer: 0.9, soldier: 0.3, mayor: 0.6, monk: 0.9,
    butler: 0.5, drunk: 0.7, recluse: 0.5, saint: 0.4,
    poisoner: 0.9, spy: 0.9, scarlet: 0.6, baron: 0.5, imp: 1
  },

  // ── 6. 玩家水平 ──
  // 历史胜率平滑：(胜场 + a) / (场次 + b)；座位效果限制在 [min, max]，几局之后才明显拉开。
  skillPrior: { a: 5, b: 10, min: 0.85, max: 1.15 },

  // ── 7. 公开信息推理 ──
  // 善良玩家把某条信息在线下分享出来的概率（从公开推理的角度）。持续信息位前期常藏身份。
  infoShare: { firstNight: 0.85, ongoingEarly: 0.55, ongoingLate: 0.85, dead: 0.9 },
  // 善良方认为某条信息"没被醉/毒"的把握。首夜只面临酒鬼与首夜毒，持续信息位还会被投毒者盯上。
  infoReliability: { firstNight: 0.88, ongoing: 0.8 },

  // ── 8. 说书人手法 ──
  storyteller: {
    // 给醉酒/中毒玩家的假信息若与公开信息严重矛盾，玩家会立刻怀疑自己中毒；每"nat 的意外程度"扣多少效用。
    falseInfoPlausibility: 0.015,
    // 醉酒/中毒玩家的假信息与"掩护世界"（说书人为醉/毒玩家虚构的一套邪恶阵营）一致时加分，使多晚的假信息前后自洽。
    coverWorldBonus: 0.03,
    // 容忍区间：局势离目标不超过 band 时，平衡项权重降到 bandWeight，让玩家凭本事打出的优势能保住一部分。
    toleranceBand: 0.15,
    bandWeight: 0.4,
    // 悬念项：处决机会还多时，避免领先的一方把局面锁死——善良已领先时恶魔被公开信息锁定（>lockHigh），
    // 邪恶已领先时恶魔彻底隐身（<lockLow）。落后一方的"锁死"是翻盘，不扣分（双向都扣会系统性偏向邪恶）。
    suspenseWeight: 0.15,
    lockHigh: 0.6,
    lockLow: 0.03,
    // 彻底隐身的下限按人数缩放：lockLowRel / (存活人数 − 1)。设置后优先于 lockLow。
    lockLowRel: 0.35,
    // 醉/毒的送葬者、守鸦人看到的假角色：顺着恶魔伪装 +、不在场的角色 +、与别人自认的身份撞车 −。
    revealBluffBonus: 0.02,
    revealOutOfPlayBonus: 0.01,
    revealClashPenalty: 0.015,
    // 反推防护：任意两个候选的选择概率之比不超过 maxOdds，并按 explore 比例与均匀分布混合。
    maxOdds: { 0.4: 4, 0.7: 12, 1: 30 },
    explore: { 0.4: 0.2, 0.7: 0.1, 1: 0.05 },
    // 高杠杆裁定（镇长转移、传位、白天登记）至少保留的反直觉概率。
    highLeverageExplore: 0.2,
    // 醉/毒玩家拿到真信息的最低概率，避免"信息怪 = 必中毒"。
    droisonedTruthFloor: 0.15,
    // 每局开始时给目标胜率加一个只有说书人可见的随机偏移，玩家无法确切知道本局 AI 往哪个方向调。
    targetJitter: 0.04
  },

  // ── 9. 给大模型的说书人准则 ──
  // 接入大模型时会附在提示词里。可以写你们群的说书人习惯与规则偏好。
  llmGuidelines: [
    '健康且清醒的玩家只能得到真实信息；候选项已经全部合法，只需在其中选择。',
    '醉酒或中毒玩家的假信息要像真的：与他之前收到的信息前后一致，不要与公开事实明显矛盾。',
    '目标是让对局保持悬念到最后一两天，而不是让某一方速胜或必败。',
    '不要只看胜率数字：优先选择能制造有趣推理、又不会让某位玩家整局毫无作为的选项。'
  ]
};

/** 读取角色强度：支持单个数或按人数分段线性插值。 */
export function knowledgeStrength(key, seatCount) {
  const v = KNOWLEDGE.roleStrength[key];
  if (v == null) return { value: 0, perSize: false };
  if (typeof v === 'number') return { value: v, perSize: false };
  const pts = Object.entries(v).map(([n, x]) => [Number(n), Number(x)]).sort((a, b) => a[0] - b[0]);
  const n = seatCount;
  if (n <= pts[0][0]) return { value: pts[0][1], perSize: true };
  for (let i = 1; i < pts.length; i++) {
    if (n <= pts[i][0]) {
      const [n0, x0] = pts[i - 1];
      const [n1, x1] = pts[i];
      return { value: x0 + ((x1 - x0) * (n - n0)) / (n1 - n0), perSize: true };
    }
  }
  return { value: pts[pts.length - 1][1], perSize: true };
}
