// 梦殒春宵的开局知识：每个角色在场时对善良胜率的影响（对数几率，正 = 偏善良）与各人数的胜率偏置。
// SNV_ROLE_PRIOR 是按社区经验给的先验（信息强的镇民、舞蛇人偏善良；镜像双子、涡流、诺-达鲺偏邪恶）；
// 在修正胜负标签后的 8797 局纯随机自对局上拟合（种子 m17train，λ=20）。
// 按整局分组的五折交叉验证 Brier 分别为全局 0.235940、分段 0.236060、缩放 0.235913，采用按人数段缩放。
// 模拟玩家不会伪装、不会利用心上人或理发师之类的角色，真实对局积累后应再用 calibrate --records --edition snv 校准（见 docs/社区经验与真实数据.md）。

export const SNV_ROLE_PRIOR = {
  clockmaker: 0.05, dreamer: 0.15, snakecharmer: 0.25, mathematician: 0.05, flowergirl: 0.1, towncrier: 0.1, oracle: 0.15,
  savant: 0.15, seamstress: 0.1, philosopher: 0.15, artist: 0.1, juggler: 0.05, sage: 0.15,
  mutant: -0.05, sweetheart: -0.15, barber: -0.2, klutz: -0.2,
  eviltwin: -0.35, witch: -0.2, cerenovus: -0.15, pithag: -0.15,
  fanggu: 0.1, vigormortis: 0, nodashii: -0.15, vortox: -0.2
};

// 全局强度与人数偏置共同决定开局胜率。没有分段系数时使用全局强度。
export const SNV_ROLE_STRENGTH = { clockmaker: 0.35, dreamer: 0.25, snakecharmer: -0.18, mathematician: 0.17, flowergirl: 0.34, towncrier: 0.05, oracle: 0.1, savant: 0.07, seamstress: 0, philosopher: 0.07, artist: 0.07, juggler: 0.03, sage: 0.23, mutant: -0.2, sweetheart: -0.05, barber: -0.11, klutz: -0.24, eviltwin: -0.72, witch: -0.08, cerenovus: -0.05, pithag: 0.01, fanggu: 0.14, vigormortis: 0.12, nodashii: -0.02, vortox: -0.49 };

/** 配板强度的人数分段：角色信息密度、外来者代价与恶魔骚扰能力都随人数变化。 */
export const SNV_SETUP_GROUPS = [['small', 5, 7], ['mid', 8, 11], ['big', 12, 15]];
export const snvSetupGroupOf = n => (SNV_SETUP_GROUPS.find(([, lo, hi]) => n >= lo && n <= hi) || SNV_SETUP_GROUPS[SNV_SETUP_GROUPS.length - 1])[0];

/** 分段强度；某段缺失时回退到 SNV_ROLE_STRENGTH。 */
export const SNV_ROLE_STRENGTH_BY_SIZE = {
  small: {},
  mid: {},
  big: {}
};

/** 人数段对角色强度总和的缩放，偏置单独拟合。 */
export const SNV_SETUP_SCALE = { small: 0.93, mid: 1.17, big: 1.01 };

/** 恶魔出场权重只影响候选顺序与多样性抽取；恶魔角色本身的强度仍在 SNV_ROLE_STRENGTH 中参与胜率估算。 */
export const SNV_DEMON_WEIGHT = { fanggu: 1, vigormortis: 1, nodashii: 1, vortox: 1 };

/** 有目标的配板里，仍有一定比例先按出场权重选定恶魔、只在该恶魔下优化其余角色；真人说书人也会为新鲜感与叙事差异保留恶魔多样性。 */
export const SNV_DEMON_VARIETY_RATE = 0.3;

/**
 * 角色的桌面参与度（0–1）：只用于 AI 补位较多时把更需要发言、判断与主动使用的身份优先留给真人。
 * 不参与胜率校准；邪恶身份通常比被动好人身份更“有事可做”。
 */
export const SNV_ROLE_ACTIVITY = {
  clockmaker: 0.55, dreamer: 0.8, snakecharmer: 0.95, mathematician: 0.75, flowergirl: 0.7, towncrier: 0.7, oracle: 0.65,
  savant: 0.85, seamstress: 0.75, philosopher: 0.95, artist: 0.9, juggler: 0.85, sage: 0.55,
  mutant: 0.75, sweetheart: 0.45, barber: 0.55, klutz: 0.65,
  eviltwin: 1, witch: 0.9, cerenovus: 0.9, pithag: 0.9,
  fanggu: 1, vigormortis: 1, nodashii: 1, vortox: 1
};

/** 各人数的胜率偏置（对数几率）。 */
export const SNV_SETUP_BIAS = { 5: -0.16, 6: -0.14, 7: -0.16, 8: -0.37, 9: 0.11, 10: -0.53, 11: -0.18, 12: -0.15, 13: -0.39, 14: -0.55, 15: -0.32 };
