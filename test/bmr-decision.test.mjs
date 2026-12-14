import test from 'node:test';
import assert from 'node:assert/strict';
import { setDecisionCapture } from '../ai/policy.mjs';
import { isHealthy } from '../rules/status.mjs';
import { checkWin } from '../rules/win.mjs';
import { playGame, seedGame, unseedGame } from '../scripts/simulate.mjs';

test('Property 10 · 真实裁定只提供合法信息和不导致立即终局的修补匠候选', t => {
  const hits = { healthy: 0, sick: 0, tinker: 0 };
  const roles = new Set();
  try {
    setDecisionCapture(({ room, candidates, meta }) => {
      if (meta.kind === 'info') {
        roles.add(meta.role);
        const healthy = isHealthy(room, meta.seat);
        assert.ok(candidates.some(c => c.truthful === true));
        if (healthy) assert.ok(candidates.every(c => c.truthful === true));
        else assert.ok(candidates.some(c => c.truthful === false));
        hits[healthy ? 'healthy' : 'sick']++;
      }
      if (meta.kind === 'bmr_tinker' && candidates.some(c => c.key === 'yes')) {
        const copy = structuredClone(room);
        const i = copy.seats.findIndex(s => s.role === 'tinker');
        assert.ok(copy.seats[i].alive && isHealthy(copy, i));
        copy.seats[i].alive = false;
        assert.ok(!checkWin(copy));
        hits.tinker++;
      }
    });
    for (let i = 0; i < 120; i++) {
      seedGame('bmr-property10:' + i);
      playGame({ edition: 'bmr', players: 7 + i % 5, mode: 'random', storyteller: i % 2 === 0 });
    }
    assert.deepEqual(roles, new Set(['godfather', 'grandmother', 'chambermaid']));
    assert.ok(Object.values(hits).every(x => x > 0));
    t.diagnostic(JSON.stringify(hits));
  } finally { setDecisionCapture(null); unseedGame(); }
});
