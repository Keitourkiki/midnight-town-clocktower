// 玩法指南：每个剧本的每个角色都有玩法提示；docs/玩法指南.md 与数据一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { allEditions } from '../rules/registry.mjs';
import { guideMarkdown, GUIDE_FILE } from '../scripts/guide.mjs';

test('玩法指南：每个角色都有提示，文档与数据一致', () => {
  for (const ed of allEditions()) {
    assert.ok(ed.guide?.sections?.length, `${ed.id} 有规则章节`);
    for (const k of Object.values(ed.groups).flat()) assert.ok(ed.guide.tips[k]?.length > 10, `${ed.id} 的 ${k} 有提示`);
  }
  assert.equal(fs.readFileSync(GUIDE_FILE, 'utf8').replace(/\r\n/g, '\n'), guideMarkdown(), '请运行 node scripts/guide.mjs');
});
