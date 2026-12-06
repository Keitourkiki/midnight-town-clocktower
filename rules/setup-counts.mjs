// 官方配板人数表（镇民/外来者/爪牙/恶魔数量）。

export const SETUP_TABLE = {
  5:  { townsfolk: 3, outsider: 0, minion: 1, demon: 1 },
  6:  { townsfolk: 3, outsider: 1, minion: 1, demon: 1 },
  7:  { townsfolk: 5, outsider: 0, minion: 1, demon: 1 },
  8:  { townsfolk: 5, outsider: 1, minion: 1, demon: 1 },
  9:  { townsfolk: 5, outsider: 2, minion: 1, demon: 1 },
  10: { townsfolk: 7, outsider: 0, minion: 2, demon: 1 },
  11: { townsfolk: 7, outsider: 1, minion: 2, demon: 1 },
  12: { townsfolk: 7, outsider: 2, minion: 2, demon: 1 },
  13: { townsfolk: 9, outsider: 0, minion: 3, demon: 1 },
  14: { townsfolk: 9, outsider: 1, minion: 3, demon: 1 },
  15: { townsfolk: 9, outsider: 2, minion: 3, demon: 1 }
};

export function clampSeatCount(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 7;
  return Math.max(5, Math.min(15, Math.round(num)));
}

export function getBaseSetup(seatCount) {
  const c = clampSeatCount(seatCount);
  return { ...(SETUP_TABLE[c] || SETUP_TABLE[7]) };
}
