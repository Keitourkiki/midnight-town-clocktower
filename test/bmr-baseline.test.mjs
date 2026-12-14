import test from 'node:test';
import assert from 'node:assert/strict';
import { bmrAcceptance } from '../scripts/baseline.mjs';

const grid = () => [5, 7, 10, 13, 15].flatMap(players => ['newbie', 'balanced', 'hard', 'random'].map(mode => ({
  players, mode, games: 101, stalled: 1, finished: 100, goodWins: 58,
  oracleViolations: 0, oracleChecked: 100, day1Bias: players === 5 ? -.06 : .035,
  byDemon: { zombuul: [5, 12], pukka: [15, 30], shabaloth: [15, 30], po: [23, 28] }
})));

test('黯月初升验收包含边界，留出和不完整试跑不给总判定', () => {
  assert.equal(bmrAcceptance(grid()).pass, true);
  assert.equal(bmrAcceptance(grid(), true).pass, null);
  assert.equal(bmrAcceptance(grid().slice(1)).pass, null);
});

test('逐格报告六条验收线和缺席的恶魔，偏差在取整前比较', () => {
  const cells = grid();
  const c = cells[1];
  Object.assign(c, { goodWins: 59, day1Bias: -.06001, oracleViolations: 2 });
  delete c.byDemon.po;
  Object.assign(cells[3], { stalled: 2, finished: 99 });
  const { pass, failures } = bmrAcceptance(cells);
  assert.equal(pass, false);
  assert.equal(failures.length, 7);
  for (const detail of ['违规 2', '卡死 2/101', '59.000%', '新手', '-6.001%', '平均绝对偏差', 'po 占比 0.000%']) {
    assert.ok(failures.some(f => f.includes(detail)), detail);
  }
});
