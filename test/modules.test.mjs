// 模块自检。单文件版把所有模块拼进同一个作用域，漏写的 import 在单文件版里不会报错；
// 服务端模式下浏览器按 ES 模块加载，要执行到那一行才报 ReferenceError。这里静态检查每个前端会加载的模块。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { moduleOrder } from '../scripts/build.mjs';
import { codeIdents } from '../scripts/lib/js-idents.mjs';

const TOP = /^(?:export\s+)?(?:async\s+)?(?:function\s+|(?:const|let|class)\s+)([A-Za-z_$][\w$]*)/gm;
const IMPORT = /^(?:import|export)\s*\{([\s\S]*?)\}\s*from\s*'[^']+';?/gm;
const esc = s => s.replace(/\$/g, '\\$');

// 名字在本文件里被局部声明（变量、解构、函数参数）遮住时，不算漏写 import。
function shadowed(src, id) {
  const n = esc(id);
  return new RegExp(`\\b(?:const|let|var)\\s+(?:${n}\\b|[{[][^=;]*\\b${n}\\b[^=;]*[}\\]]\\s*=)`).test(src)
    || new RegExp(`\\(([^()]*[^.\\w$])?${n}\\b[^()]*\\)\\s*(?:=>|\\{)`).test(src)
    || new RegExp(`(?<![.\\w$])${n}\\s*=>`).test(src)
    || new RegExp(`\\bcatch\\s*\\(\\s*${n}\\s*\\)`).test(src)
    // 类或对象里的方法定义 `name(args) {`
    || new RegExp(`^\\s+(?:(?:async|static|get|set)\\s+)*${n}\\s*\\([^)]*\\)\\s*\\{`, 'm').test(src);
}

test('前端加载的每个模块：用到的其他模块的顶层名字都已 import', () => {
  const files = moduleOrder();
  const owner = new Map();
  const srcOf = new Map();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
    srcOf.set(f, src);
    for (const m of src.matchAll(TOP)) owner.set(m[1], f);
  }
  const problems = [];
  for (const f of files) {
    const src = srcOf.get(f);
    const imported = new Set([...src.matchAll(IMPORT)].flatMap(m => m[1].split(',').map(s => s.trim()).filter(Boolean)));
    const body = src.replace(IMPORT, '');
    for (const id of codeIdents(body)) {
      const o = owner.get(id);
      if (!o || o === f || imported.has(id) || shadowed(body, id)) continue;
      problems.push(`${f} 用到了 ${o} 的 ${id}，但没有 import`);
    }
  }
  assert.deepEqual(problems, []);
});
