// 读取社区经验里的角色强度（支持按人数分段线性插值）。

import { KNOWLEDGE } from '../editions/tb/knowledge.mjs';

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
