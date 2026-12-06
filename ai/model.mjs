// AI 说书人模型的版本开关。生产环境始终是 v2；v1 只供基线对照（scripts/baseline.mjs --model v1）在同一份代码、
// 同一批种子下重现 v1 的推理与胜率模型，用来做配对比较。
//
//   noise  不可靠来源（醉/毒）每条信息的似然：'answer' = 按答案空间（v2），'flat' = 固定 0.5（v1）
//   coef   实时胜率系数：'v2' = 按人数分组的系数（含开局强度特征），'v1' = v1 的单组系数

const MODEL = { noise: 'answer', coef: 'v2' };

export function setModelVariant(v) {
  if (v === 'v1') Object.assign(MODEL, { noise: 'flat', coef: 'v1' });
  else if (v == null || v === 'v2') Object.assign(MODEL, { noise: 'answer', coef: 'v2' });
  else if (typeof v === 'object') Object.assign(MODEL, v);
  else throw new Error(`未知的模型版本 ${v}`);
}

export const modelVariant = () => ({ ...MODEL });
