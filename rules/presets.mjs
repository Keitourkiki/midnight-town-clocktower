// 预设房间（固定房间号对应的固定配置，用于演示与测试）。

import { ROLES } from '../editions/tb/roles.mjs';

export const PRESET_ROOMS = {
  VIP888: ['imp', 'poisoner', 'slayer', 'fortune', 'monk', 'empath', 'mayor'],
  GOD666: ['slayer', 'imp', 'scarlet', 'fortune', 'virgin', 'ravenkeeper', 'saint'],
  IMP001: { 1: 'imp' },
  SLAYER: { 1: 'slayer' },
  FORTUN: { 1: 'fortune' },
  RAVEN1: { 1: 'ravenkeeper' },
  SPY001: { 1: 'spy' },
  POISON: { 1: 'poisoner' },
  SCARLT: { 1: 'scarlet' },
  BARON1: { 1: 'baron' },
  DRUNK1: { 1: 'drunk' },
  VIRGIN: { 1: 'virgin' },
  MAYOR1: { 1: 'mayor' },
  SAINT1: { 1: 'saint' },
  MONK01: { 1: 'monk' },
  SOLDIR: { 1: 'soldier' },
  BUTLER: { 1: 'butler' },
  RECLUS: { 1: 'recluse' },
  CHEF01: { 1: 'chef' },
  EMPATH: { 1: 'empath' },
  UNDERT: { 1: 'undertaker' },
  WASH01: { 1: 'washerwoman' },
  LIBR01: { 1: 'librarian' },
  INVEST: { 1: 'investigator' }
};

export function resolvePreset(code, N) {
  const c = String(code || '').trim().toUpperCase();
  const out = {};
  const p = PRESET_ROOMS[c];
  if (typeof p === 'string' && ROLES[p]) out[0] = p;
  else if (Array.isArray(p)) p.forEach((r, i) => { if (i < N && ROLES[r]) out[i] = r; });
  else if (p && typeof p === 'object') {
    for (const [k, r] of Object.entries(p)) {
      const idx = Number(k) - 1;
      if (idx >= 0 && idx < N && ROLES[r]) out[idx] = r;
    }
  } else {
    const m = c.match(/^S?(\d{1,2})?([A-Z]{3,12})$/);
    if (m) {
      const idx = Math.max(0, Math.min(N - 1, (Number(m[1]) || 1) - 1));
      const slug = m[2].toLowerCase();
      const key = Object.keys(ROLES).find(k => k === slug || (slug.length >= 4 && k.startsWith(slug)));
      if (key) out[idx] = key;
    }
  }
  return out;
}
