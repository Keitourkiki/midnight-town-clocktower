// 数值小工具。

export const logistic = x => 1 / (1 + Math.exp(-x));
export const clamp01 = (x, lo = 0.02, hi = 0.98) => Math.max(lo, Math.min(hi, x));
export const round2 = x => Math.round(x * 100) / 100;
