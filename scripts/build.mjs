// 生成单文件版 HTML（可直接双击打开或静态托管，不需要服务端）：
//   node scripts/build.mjs
// 源文件：dist/index.html + dist/style.css + core / knowledge / storyteller / engine / cloud 模块 + dist/app.js
// 输出：根目录 index.html 与 午夜镇-血染钟楼-跨网联机单文件版.html（两者内容相同，请勿手改）
// 仅服务端使用的 server.mjs、llm.mjs、records.mjs 不会打包进单文件版。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const MODULES = ['core.mjs', 'knowledge.mjs', 'storyteller.mjs', 'engine.mjs', 'cloud.mjs', 'dist/app.js'];
const OUTPUTS = ['index.html', '午夜镇-血染钟楼-跨网联机单文件版.html'];

// 去掉模块语法，按依赖顺序拼成一个普通脚本。
function stripModule(src, name) {
  const out = src
    .replace(/^import\s*\{[\s\S]*?\}\s*from\s*'\.\/[^']+';?[ \t]*\n/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?function|const|let|class)/gm, '');
  if (/^\s*(import|export)\b/m.test(out)) throw new Error(`${name} 中仍有无法处理的 import/export 语句`);
  return out;
}

function topLevelNames(src) {
  return [...src.matchAll(/^(?:const|let|class|(?:async\s+)?function)\s+([A-Za-z_$][\w$]*)/gm)].map(m => m[1]);
}

const seen = new Map();
const parts = MODULES.map(name => {
  const code = stripModule(read(name), name);
  for (const n of topLevelNames(code)) {
    if (seen.has(n)) throw new Error(`顶层名称冲突：${n} 同时出现在 ${seen.get(n)} 与 ${name}`);
    seen.set(n, name);
  }
  return `// ── ${name} ──\n${code}`;
});
const js = parts.join('\n');
const css = read('dist/style.css');
if (js.includes('</script')) throw new Error('脚本中出现 </script，会提前闭合标签');
if (css.includes('</style')) throw new Error('样式中出现 </style，会提前闭合标签');

let html = read('dist/index.html');
const linkTag = '<link rel="stylesheet" href="style.css">';
const scriptTag = '<script type="module" src="app.js"></script>';
if (!html.includes(linkTag) || !html.includes(scriptTag)) throw new Error('dist/index.html 结构已变化，请同步更新 build.mjs');
html = html
  .replace('<!doctype html>', '<!doctype html>\n<!-- 由 scripts/build.mjs 自动生成，请修改 dist/ 与 *.mjs 源文件后重新生成 -->')
  .replace(linkTag, () => `<style>\n${css}\n  </style>`)
  .replace(scriptTag, () => `<script>\n${js}\n</script>`);

for (const out of OUTPUTS) fs.writeFileSync(path.join(ROOT, out), html, 'utf8');
console.log(`已生成 ${OUTPUTS.join('、')}（${(Buffer.byteLength(html) / 1024).toFixed(0)} KB）`);
