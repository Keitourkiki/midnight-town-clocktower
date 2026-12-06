// 按效用抽样（带反推防护）。

import { nearestKey, temperatureOf } from './config.mjs';
import { pick, ruleRand, setupRand } from '../core/random.mjs';
import { KNOWLEDGE } from '../editions/tb/knowledge.mjs';

/**
 * 按效用抽样，带两道反推防护：
 *   1. 赔率上限：任意两个候选的选择概率之比不超过 maxOdds（温度会被自动抬高到满足这一点）；
 *   2. 探索混合：以 explore 的比例与均匀分布混合，任何合法候选都有被选中的可能。
 * 返回 { item, probs }，probs 为每个候选的最终选择概率（写入记录，用于事后评估可被反推的程度）。
 */
export function choose(items, utils, cfg, { explore = null } = {}) {
  if (!items.length) return { item: null, probs: [] };
  if (cfg == null) {
    const probs = items.map(() => 1 / items.length);
    return { item: pick(items, ruleRand), probs };
  }
  const st = KNOWLEDGE.storyteller || {};
  const maxOdds = nearestKey(st.maxOdds, cfg.intensity) ?? 12;
  const eta = explore ?? nearestKey(st.explore, cfg.intensity) ?? 0.1;
  const umax = Math.max(...utils);
  const umin = Math.min(...utils);
  const T = Math.max(temperatureOf(cfg), (umax - umin) / Math.log(Math.max(1.0001, maxOdds)));
  const w = utils.map(u => Math.exp((u - umax) / T));
  const sum = w.reduce((a, b) => a + b, 0);
  const probs = w.map(x => (1 - eta) * (x / sum) + eta / items.length);
  let r = ruleRand();
  for (let i = 0; i < items.length; i++) {
    r -= probs[i];
    if (r <= 0) return { item: items[i], probs };
  }
  return { item: items[items.length - 1], probs };
}

export function softPick(items, utilOf, temperature) {
  if (!items.length) return null;
  if (temperature == null) return pick(items, setupRand);
  const u = items.map(utilOf);
  const max = Math.max(...u);
  const w = u.map(x => Math.exp((x - max) / Math.max(1e-4, temperature)));
  let r = setupRand() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) {
    r -= w[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}
