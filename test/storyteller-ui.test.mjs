import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROLES, ROLE_GROUPS, roleAlign } from '../core.mjs';
import { roleDef } from '../engine.mjs';

// 与 SSE 前端测试一样，直接运行 app.js 里的渲染函数，不初始化页面和联机服务。
const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
function section(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `找不到前端代码段 ${start}`);
  return source.slice(from, to);
}
const renderers = new Function('room', 'ROLES', 'ROLE_GROUPS', 'roleAlign', 'roleDef', `
  ${section('const esc =', 'const txt =')}
  ${section('const roomEdition =', 'const EDITION_EN =')}
  ${section('const TAG =', 'function pickBlock(')}
  ${section('const roleNameOf =', 'function renderStConsole(')}
  return { seatTag, editionGrimoireHtml, stAnalysisHtml, stSetupHtml, stToolsHtml, stLogHtml, editionStHtml };
`);
const ui = room => renderers(room, ROLES, ROLE_GROUPS, roleAlign, roleDef);

test('说书人座位标签、魔典和裁定记录把特殊字符作为文字显示，只转义一次', () => {
  const name = '甲 & <乙>', text = '甲 &#38; &#60;乙&#62;';
  const seat = { alive: true, roleName: name, roleSymbol: name };
  const g = { reminders: [{ seat: 0, key: 'mad', active: true, text: name }] };
  const view = ui({ edition: { id: 'snv' }, grimoire: g });
  assert.ok(view.seatTag(seat, 0, 'day', true).includes(text + '·疯'));
  assert.equal(view.editionGrimoireHtml([seat], g).split(text).length - 1, 3);
  assert.ok(view.stLogHtml([{ day: '02', title: name }]).includes('第 2 天'));
});

test('说书人配板和工具使用数字座号，未知伪装保留原文', () => {
  const seats = Array.from({ length: 7 }, (_, i) => ({ index: String(i), name: '甲', alive: true }));
  const view = ui({ seats });
  const setup = view.stSetupHtml({ roles: ['fortune', 'chef', 'monk', 'slayer', 'mayor', 'spy', 'imp'], bluffKeys: ['甲"乙&丙'] });
  assert.ok(setup.includes('value="甲&#34;乙&#38;丙" selected>甲&#34;乙&#38;丙</option>'));
  assert.match(setup, /value="0"[^>]*>1号 甲/);
  assert.match(view.stToolsHtml(), /value="0">1号 甲/);
});

test('说书人局势分析、疯狂裁定和举报统一将字符串座号转成数字', () => {
  const view = ui({ phase: 'day', seats: [{ name: '甲' }, { name: '乙' }] });
  const analysis = view.stAnalysisHtml({ suspects: [{ seat: '1', p: 0.5 }], notes: [] });
  assert.match(analysis, />2号 50%/);
  const madness = { mad: [{ seat: '01', kind: 'mutant' }], reports: [{ by: '0', x: '1' }] };
  const html = view.editionStHtml({ edition: { madness } });
  assert.match(html, /data-st-mad="1"/);
  assert.match(html, /1号 → 2号/);
  madness.mad[0].seat = '待定';
  const unknown = view.editionStHtml({ edition: { madness } });
  assert.doesNotMatch(unknown, /待定/);
  assert.match(unknown, /data-st-mad="[^"]*" disabled/);
});
