// 真实对局记录的读取与统计（服务端与校准脚本使用，不下发到浏览器）。
// 记录格式：每行一个 JSON。type=game 为一局（engine.buildGameRecord），type=feedback 为终局评价。

import fs from 'node:fs';
import path from 'node:path';

export function readRecordLines(dirOrFile) {
  if (!dirOrFile || !fs.existsSync(dirOrFile)) return [];
  const files = fs.statSync(dirOrFile).isDirectory()
    ? fs.readdirSync(dirOrFile).filter(f => f.endsWith('.jsonl')).sort().map(f => path.join(dirOrFile, f))
    : [dirOrFile];
  const out = [];
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {}
    }
  }
  return out;
}

/**
 * 把对局与评价按 recordId 合并。每点一题服务端就追加一行（内容是该玩家到目前为止的全部答案），
 * 所以同一局同一座位只保留时间最晚的一行。
 * 旧记录的 outcome.winAlign 是按"判词里有没有'邪恶'"算的，"善良阵营获胜（邪恶的呆瓜选中了邪恶玩家）"会被记成邪恶获胜；
 * 有判词时按开头重新算（与 rules/win.mjs 的 winAlignOf 相同；这里不引用前端模块）。
 */
const recordWinAlign = winner => {
  const s = String(winner || '');
  return s.startsWith('善良') ? 'good' : s.startsWith('邪恶') ? 'evil' : null;
};

export function joinRecords(lines) {
  const games = new Map();
  for (const l of lines) {
    if (l.type !== 'game' || !l.id) continue;
    const a = recordWinAlign(l.outcome?.winner);
    games.set(l.id, { ...l, ...(a && a !== l.outcome.winAlign ? { outcome: { ...l.outcome, winAlign: a } } : {}), feedback: [] });
  }
  const latest = new Map();
  for (const l of lines) {
    if (l.type !== 'feedback' || !games.has(l.recordId)) continue;
    const k = `${l.recordId}:${l.storyteller ? 'st' : l.seat}`;
    if (!latest.has(k) || (l.at || 0) >= (latest.get(k).at || 0)) latest.set(k, l);
  }
  for (const l of latest.values()) games.get(l.recordId).feedback.push(l);
  return [...games.values()];
}

const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r2 = x => (x == null ? null : Math.round(x * 100) / 100);
const nums = (fs, k) => fs.map(f => f[k]).filter(v => typeof v === 'number' && Number.isFinite(v));
const avg = (fs, k) => r2(mean(nums(fs, k)));

/** 统计：按人数/风格的善良胜率、预测的 Brier 分、终局评价。 */
export function summarizeGames(games) {
  const group = key => {
    const m = {};
    for (const g of games) {
      const k = key(g);
      (m[k] ||= []).push(g);
    }
    return Object.fromEntries(Object.entries(m).map(([k, gs]) => [k, {
      games: gs.length,
      goodWinRate: r2(mean(gs.map(g => (g.outcome?.winAlign === 'good' ? 1 : 0)))),
      avgDays: r2(mean(gs.map(g => g.outcome?.days || 0)))
    }]));
  };
  const brier = [];
  for (const g of games) {
    const y = g.outcome?.winAlign === 'good' ? 1 : 0;
    for (const f of g.forecasts || []) if (f.p != null) brier.push((f.p - y) ** 2);
  }
  // 每份评价附上：该座位本局是否拿到过假信息（用来检验假信息是否容易被看穿）。
  const fb = games.flatMap(g => (g.feedback || []).map(f => {
    const info = (g.ledger || []).filter(e => e.t === 'info' && e.seat === f.seat);
    return { ...f, mode: g.config?.mode || 'unknown', gotFalse: info.some(e => e.truthful === false), gotInfo: info.length > 0 };
  }));
  const st = fb.filter(f => f.storyteller);
  const players = fb.filter(f => !f.storyteller);
  const shared = nums(players, 'shared');
  return {
    games: games.length,
    humanStorytellerGames: games.filter(g => g.humanStoryteller).length,
    byPlayers: group(g => g.players),
    byMode: group(g => g.config?.mode || 'unknown'),
    forecastBrier: brier.length ? Math.round(mean(brier) * 10000) / 10000 : null,
    forecastSamples: brier.length,
    feedback: {
      count: fb.length,
      storytellers: st.length,
      players: players.length,
      // -2 = 邪恶明显占优 … +2 = 善良明显占优；理想值 0。玩家亮身份后的判断受胜负影响，以说书人的为准。
      avgBalance: avg(fb, 'balance'),
      avgBalanceSt: avg(st, 'balance'),
      avgBalancePlayers: avg(players, 'balance'),
      avgFun: avg(fb, 'fun'),
      avgSuspense: avg(fb, 'suspense'),
      avgAgency: avg(players, 'agency'),
      // shared：2 = 前两天就说了，1 = 后期或死后才说，0 = 没说过。分别对应推理模型的 infoShare.ongoingEarly / ongoingLate。
      sharedRate: shared.length ? r2(shared.filter(v => v >= 1).length / shared.length) : null,
      earlyShareRate: shared.length ? r2(shared.filter(v => v >= 2).length / shared.length) : null,
      naturalFalse: avg(players.filter(f => f.gotFalse), 'natural'),
      naturalTrue: avg(players.filter(f => f.gotInfo && !f.gotFalse), 'natural'),
      byMode: Object.fromEntries(Object.entries(fb.reduce((m, f) => ((m[f.mode] ||= []).push(f), m), {}))
        .map(([k, fs]) => [k, { count: fs.length, avgBalance: avg(fs.filter(f => f.storyteller).length ? fs.filter(f => f.storyteller) : fs, 'balance'), avgSuspense: avg(fs, 'suspense'), avgFun: avg(fs, 'fun') }]))
    }
  };
}
