// 角色强度与伪装价值（先验来自社区经验），以及信息角色分类。

import { knowledgeStrength } from './knowledge.mjs';
import { KNOWLEDGE } from '../editions/tb/knowledge.mjs';
import { roleTeam } from '../rules/registry.mjs';
import { clampSeatCount } from '../rules/setup-counts.mjs';

// ───────────────────────── 角色强度 ─────────────────────────

// 角色强度、组合修正、伪装价值等先验全部来自 editions/tb/knowledge.mjs，可由社区经验覆盖。

export const INFO_ROLES = new Set(['washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortune', 'undertaker', 'ravenkeeper']);
export const ONGOING_INFO = new Set(['empath', 'fortune', 'undertaker', 'ravenkeeper']);

/**
 * 角色强度。按人数分段给出的值直接插值；单个数值时，外来者/爪牙按 sizeScaling 随人数放大
 * （人少时每个外来者、每个爪牙的影响更大）。
 */
export function roleStrength(key, seatCount) {
  const n = clampSeatCount(seatCount);
  const { value, perSize } = knowledgeStrength(key, n);
  if (perSize) return value;
  const scale = KNOWLEDGE.sizeScaling?.[roleTeam(key)] || 0;
  return value * (1 + (10 - n) * scale);
}

export const bluffValue = k => KNOWLEDGE.bluffValue?.[k] ?? 0.5;
