// 独立合法性检查（scripts/lib/oracle-tb.mjs）：不信任引擎给候选打的 truthful 标记，按账本重建当时的局面再判断。
import test from 'node:test';
import assert from 'node:assert/strict';
import { auditLedger } from '../scripts/lib/oracle-tb.mjs';
import { playGameSafe, warmSetupBaselines } from '../scripts/simulate.mjs';
import { setRandomSource, seededRandom } from '../core.mjs';

function seededGames(n, prefix) {
  warmSetupBaselines();
  const out = [];
  try {
    for (let g = 0; g < n; g++) {
      setRandomSource(seededRandom(`${prefix}:${g}`));
      const r = playGameSafe({ players: 5 + (g % 11), mode: ['random', 'balanced', 'newbie', 'hard'][g % 4] });
      if (r) out.push(r.room);
    }
  } finally {
    setRandomSource(null);
  }
  return out;
}

test('合法性：自对局里健康清醒的玩家只拿到合法信息，引擎记录的"是否健康"也与账本一致', () => {
  let checked = 0;
  for (const room of seededGames(110, 'oracle-test')) {
    const a = auditLedger(room);
    assert.equal(a.skipped, null);
    checked += a.checked;
    assert.deepEqual(a.violations, [], `${room.seats.length} 人局：${JSON.stringify(a.violations.slice(0, 2))}`);
  }
  assert.ok(checked > 400, `只检查了 ${checked} 条`);
});

test('合法性检查本身能发现问题：篡改账本里的信息或健康标记后报出违规', () => {
  const rooms = seededGames(60, 'oracle-mutate');
  const kinds = new Set();
  for (const room of rooms) {
    const i = room.ledger.findIndex(e => e.t === 'info' && e.healthy && !e.custom && e.ev && ['empath', 'chef', 'ft', 'reveal'].includes(e.ev.k));
    if (i === -1) continue;
    const r = structuredClone(room);
    const ev = r.ledger[i].ev;
    if (ev.k === 'empath' || ev.k === 'chef') ev.n += 3;
    else if (ev.k === 'ft') ev.yes = !ev.yes;
    else ev.role = ev.role === 'imp' ? 'soldier' : 'imp';
    const a = auditLedger(r);
    // 陌客/间谍可以错误登记，某些篡改恰好仍然合法；占卜的"否"改成"是"也可能被红鲱鱼、陌客解释。
    if (a.violations.length) kinds.add(ev.k);
  }
  assert.ok(kinds.size >= 3, `篡改后报出违规的信息类型：${[...kinds].join('、')}`);

  const room = rooms.find(x => x.ledger.some(e => e.t === 'info' && e.healthy));
  const r = structuredClone(room);
  r.ledger.find(e => e.t === 'info' && e.healthy).healthy = false;
  assert.ok(auditLedger(r).violations.some(v => v.kind === 'health'), '健康标记被改错时报出');
});

test('合法性检查遇到无法重建的局（说书人用魔典工具改身份）时跳过，而不是误报', () => {
  const [room] = seededGames(1, 'oracle-skip');
  const r = structuredClone(room);
  r.stLog.push({ title: '魔典工具', chosen: '将 2号 身份改为 士兵', by: '说书人' });
  const a = auditLedger(r);
  assert.ok(a.skipped);
  assert.equal(a.violations.length, 0);
});
