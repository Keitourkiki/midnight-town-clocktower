// 梦殒春宵的开局知识：每个角色在场时对善良胜率的影响（对数几率，正 = 偏善良）与各人数的胜率偏置。
// SNV_ROLE_PRIOR 是按社区经验给的先验（信息强的镇民、舞蛇人偏善良；镜像双子、涡流、诺-达鲺偏邪恶）；
// SNV_ROLE_STRENGTH / SNV_SETUP_BIAS 由 `node scripts/calibrate.mjs --edition snv --sim 4400 --seed snvcal4 --setup-lambda 40` 在纯随机风格的自对局上向先验收缩拟合。
// 模拟玩家不会伪装、不会利用心上人或理发师之类的角色，真实对局积累后应再用 --records 校准（见 docs/v2演进方案.md）。

export const SNV_ROLE_PRIOR = {
  clockmaker: 0.05, dreamer: 0.15, snakecharmer: 0.25, mathematician: 0.05, flowergirl: 0.1, towncrier: 0.1, oracle: 0.15,
  savant: 0.15, seamstress: 0.1, philosopher: 0.15, artist: 0.1, juggler: 0.05, sage: 0.15,
  mutant: -0.05, sweetheart: -0.15, barber: -0.2, klutz: -0.2,
  eviltwin: -0.35, witch: -0.2, cerenovus: -0.15, pithag: -0.15,
  fanggu: 0.1, vigormortis: 0, nodashii: -0.15, vortox: -0.2
};

export const SNV_ROLE_STRENGTH = { clockmaker: 0.18, dreamer: 0.31, snakecharmer: 0.01, mathematician: 0.06, flowergirl: 0.21, towncrier: 0.03, oracle: 0.1, savant: 0.13, seamstress: 0.11, philosopher: 0.16, artist: 0.13, juggler: 0.07, sage: 0.12, mutant: -0.08, sweetheart: -0.15, barber: -0.08, klutz: -0.36, eviltwin: -0.01, witch: -0.29, cerenovus: -0.2, pithag: -0.35, fanggu: 0.1, vigormortis: 0.16, nodashii: -0.05, vortox: -0.46 };

/** 各人数的胜率偏置（对数几率）。 */
export const SNV_SETUP_BIAS = { 5: -0.37, 6: -0.63, 7: -0.16, 8: 0.06, 9: 0.28, 10: 0.32, 11: 0.39, 12: 0.42, 13: 0.76, 14: 0.47, 15: 0.61 };
