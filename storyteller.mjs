// AI 说书人的入口（门面）：开局配板/分座、局势估算、裁量点候选打分。实现在 ai/ 下，这里只做转发，导出名字与 v1 相同。
// 纯函数，不修改 room，服务端与浏览器房主模式共用。
export { ST_MODES, ST_INTENSITIES, normalizeStConfig } from './ai/config.mjs';
export { INFO_ROLES, roleStrength } from './ai/strength.mjs';
export {
  washerwomanStranded, sampleBag, evaluateSetup, getSetupBaselines, pinSetupBaselines, setupScale, setupZ,
  setupWinChance, describeSetup, planSetup
} from './ai/setup.mjs';
export { worldExplains } from './ai/belief.mjs';
export { WIN_FEATURES, WIN_COEF } from './ai/winmodel.mjs';
export { currentFeatures, publicDemonBelief } from './ai/evaluate.mjs';
export { gameTarget, analyzeRoom, rankCandidates, setDecisionProbe } from './ai/policy.mjs';
export { sampleCoverWorld } from './ai/cover.mjs';
