// 梦殒春宵的开局知识：每个角色在场时对善良胜率的影响（对数几率，正 = 偏善良）与各人数的胜率偏置。
// SNV_ROLE_PRIOR 是按社区经验给的先验（信息强的镇民、舞蛇人偏善良；镜像双子、涡流、诺-达鲺偏邪恶）；
// SNV_ROLE_STRENGTH / SNV_SETUP_BIAS 用两个独立种子（snvv3a/snvv3b）的 4399 局纯随机自对局合并后向先验收缩拟合（λ=10，λ 本身也按交叉验证选择）。
// 人数分段在两批数据上都没有改善交叉验证（第二批 Brier 0.2216 → 0.2218），所以先只采纳全局强度；分段结构保留给真实对局或更大的新种子样本。
// 模拟玩家不会伪装、不会利用心上人或理发师之类的角色，真实对局积累后应再用 calibrate --records --edition snv 校准（见 docs/社区经验与真实数据.md）。

export const SNV_ROLE_PRIOR = {
  clockmaker: 0.05, dreamer: 0.15, snakecharmer: 0.25, mathematician: 0.05, flowergirl: 0.1, towncrier: 0.1, oracle: 0.15,
  savant: 0.15, seamstress: 0.1, philosopher: 0.15, artist: 0.1, juggler: 0.05, sage: 0.15,
  mutant: -0.05, sweetheart: -0.15, barber: -0.2, klutz: -0.2,
  eviltwin: -0.35, witch: -0.2, cerenovus: -0.15, pithag: -0.15,
  fanggu: 0.1, vigormortis: 0, nodashii: -0.15, vortox: -0.2
};

// 全局开局强度（两份独立种子的 4399 局纯随机自对局合并校准，λ=10，单位：善良胜率的对数几率；和 TB 的角色强度不同）。λ 由交叉验证选出，过强的收缩会把恶魔差异抹平。它仍是各分段缺失时的回退值。
export const SNV_ROLE_STRENGTH = { clockmaker: 0.21, dreamer: 0.37, snakecharmer: -0.27, mathematician: -0.02, flowergirl: 0.41, towncrier: -0.06, oracle: 0.04, savant: 0.06, seamstress: 0.03, philosopher: 0.17, artist: 0.13, juggler: 0.08, sage: 0.27, mutant: -0.11, sweetheart: 0.06, barber: -0.15, klutz: -0.26, eviltwin: 0.23, witch: -0.35, cerenovus: -0.36, pithag: -0.37, fanggu: 0.01, vigormortis: 0.22, nodashii: -0.02, vortox: -0.46 };

/** 配板强度的人数分段：角色信息密度、外来者代价与恶魔骚扰能力都随人数变化。 */
export const SNV_SETUP_GROUPS = [['small', 5, 7], ['mid', 8, 11], ['big', 12, 15]];
export const snvSetupGroupOf = n => (SNV_SETUP_GROUPS.find(([, lo, hi]) => n >= lo && n <= hi) || SNV_SETUP_GROUPS[SNV_SETUP_GROUPS.length - 1])[0];

/** 分段强度；某段缺失时回退到 SNV_ROLE_STRENGTH。 */
export const SNV_ROLE_STRENGTH_BY_SIZE = {
  small: {},
  mid: {},
  big: {}
};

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
export const SNV_SETUP_BIAS = { 5: -0.11, 6: 0.17, 7: 0.12, 8: 0.12, 9: 0.46, 10: 0.26, 11: 0.59, 12: 0.52, 13: 0.58, 14: 0.59, 15: 0.74 };
