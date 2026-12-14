// 生成单文件版 HTML（可直接双击打开或静态托管，不需要服务端）：
//   node scripts/build.mjs           # 写入根目录的两个单文件版
//   node scripts/build.mjs --check   # 只检查根目录的单文件版是否与源文件一致（不一致时退出码 1）
//
// 从 dist/app.js 出发沿 import 收集全部共享模块（可以在子目录里），按依赖顺序去掉 import/export 后拼成一个普通脚本。
// 约定（构建时检查）：
//   - 所有模块的顶层名字全局唯一（拼接后共用一个作用域）；
//   - 只用相对路径的具名导入 `import { a, b } from './x.mjs'`，不用 `as` 改名、不用默认导出；
//   - 门面模块可以写 `export { a, b } from './x.mjs'` / `export * from './x.mjs'`，打包时整句去掉。
// 仅服务端使用的 server.mjs、llm.mjs、records.mjs 不会被 app.js 引用，也就不会进单文件版。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
export const ENTRY = 'dist/app.js';
export const OUTPUTS = ['index.html', '午夜镇-血染钟楼-跨网联机单文件版.html'];
/** 单文件脚本里每个模块前的分隔行；黄金对照据此截出前端之前的引擎部分。 */
export const moduleMarker = name => `// ── ${name} ──`;

const IMPORT_RE = /^import\s*\{([\s\S]*?)\}\s*from\s*'(\.{1,2}\/[^']+)';?[ \t]*\n/gm;
const REEXPORT_RE = /^export\s*(?:\*|\{[\s\S]*?\})\s*from\s*'(\.{1,2}\/[^']+)';?[ \t]*\n/gm;
const posix = p => p.split(path.sep).join('/');
// 网页里 dist/ 是站点根目录，共享模块从仓库根目录提供（与 server.mjs 的静态文件规则一致）：
// 把文件路径换成网址路径再解析相对引用，解析结果优先找 dist/ 下的文件，否则找仓库根目录。
const toUrl = file => (file.startsWith('dist/') ? `/${file.slice(5)}` : `/${file}`);
const toFile = url => (fs.existsSync(path.join(ROOT, 'dist', url)) ? `dist${url}` : url.slice(1));
const resolveFrom = (from, spec) => toFile(posix(path.posix.normalize(path.posix.join(path.posix.dirname(toUrl(from)), spec))));

/** 从入口出发，按依赖在前的顺序列出全部模块（相对仓库根目录的路径）。 */
export function moduleOrder(entry = ENTRY) {
  const order = [];
  const state = new Map(); // 0 访问中，1 完成
  const visit = (file, chain) => {
    if (state.get(file) === 1) return;
    if (state.get(file) === 0) return; // 循环依赖：函数声明会提升，顶层常量的使用顺序由下面的检查兜底
    state.set(file, 0);
    const src = read(file);
    const deps = [...src.matchAll(IMPORT_RE)].map(m => resolveFrom(file, m[2])).concat([...src.matchAll(REEXPORT_RE)].map(m => resolveFrom(file, m[1])));
    for (const d of deps) {
      if (!fs.existsSync(path.join(ROOT, d))) throw new Error(`${file} 引用了不存在的模块 ${d}`);
      visit(d, [...chain, file]);
    }
    state.set(file, 1);
    order.push(file);
  };
  visit(entry, []);
  return order;
}

// 去掉模块语法，变成普通脚本里的一段。
function stripModule(src, name) {
  for (const m of src.matchAll(IMPORT_RE)) {
    if (/\bas\b/.test(m[1])) throw new Error(`${name}：打包不支持 import 里的 as 改名（${m[1].trim()}）`);
  }
  const out = src
    .replace(IMPORT_RE, '')
    .replace(REEXPORT_RE, '')
    .replace(/^export\s+(?=(?:async\s+)?function|const|let|class)/gm, '');
  if (/^\s*(import|export)\b/m.test(out)) throw new Error(`${name} 中仍有无法处理的 import/export 语句`);
  return out;
}

function topLevelNames(src) {
  return [...src.matchAll(/^(?:const|let|class|(?:async\s+)?function)\s+([A-Za-z_$][\w$]*)/gm)].map(m => m[1]);
}

/**
 * 单文件版没有 HTTP 响应头，用 <meta> 带上内容安全策略：脚本只允许这一段内联脚本（按 SHA-256 摘要），
 * 页面里被注入的 onerror= 之类的内联事件、外部脚本一律不执行。连接只放行同源接口、本机服务端（直接打开本地文件时）
 * 与两个公共 MQTT broker（127.0.0.1 供本机调试与端到端测试的本地 broker）。
 */
export function singleFileCsp(inlineScript) {
  const hash = crypto.createHash('sha256').update(inlineScript, 'utf8').digest('base64');
  return [
    "default-src 'self'",
    `script-src 'sha256-${hash}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self' http://localhost:3000 http://127.0.0.1:* ws://127.0.0.1:* wss://broker-cn.emqx.io:8084 wss://broker.emqx.io:8084",
    "base-uri 'none'"
  ].join('; ');
}

/** 生成单文件版 HTML 的完整内容（不写文件）。 */
export function buildHtml() {
  const seen = new Map();
  const parts = moduleOrder().map(name => {
    const code = stripModule(read(name), name);
    for (const n of topLevelNames(code)) {
      if (seen.has(n)) throw new Error(`顶层名称冲突：${n} 同时出现在 ${seen.get(n)} 与 ${name}`);
      seen.set(n, name);
    }
    return `${moduleMarker(name)}\n${code}`;
  });
  const js = parts.join('\n');
  const css = read('dist/style.css');
  if (js.includes('</script')) throw new Error('脚本中出现 </script，会提前闭合标签');
  if (css.includes('</style')) throw new Error('样式中出现 </style，会提前闭合标签');

  const html = read('dist/index.html');
  const linkTag = '<link rel="stylesheet" href="style.css">';
  const scriptTag = '<script type="module" src="app.js"></script>';
  const charsetTag = '<meta charset="utf-8">';
  if (!html.includes(linkTag) || !html.includes(scriptTag) || !html.includes(charsetTag)) throw new Error('dist/index.html 结构已变化，请同步更新 build.mjs');
  const inline = `\n${js}\n`;
  return html
    .replace('<!doctype html>', '<!doctype html>\n<!-- 由 scripts/build.mjs 自动生成，请修改 dist/ 与 *.mjs 源文件后重新生成 -->')
    .replace(charsetTag, () => `${charsetTag}\n  <meta http-equiv="Content-Security-Policy" content="${singleFileCsp(inline)}">`)
    .replace(linkTag, () => `<style>\n${css}\n  </style>`)
    .replace(scriptTag, () => `<script>${inline}</script>`);
}

/** 根目录的单文件版是否与源文件一致（换行符差异不算）。返回不一致的文件名列表。 */
export function staleOutputs(html = buildHtml()) {
  return OUTPUTS.filter(out => {
    const p = path.join(ROOT, out);
    return !fs.existsSync(p) || fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') !== html;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const html = buildHtml();
  if (process.argv.includes('--check')) {
    const stale = staleOutputs(html);
    console.log(stale.length ? `单文件版与源文件不一致：${stale.join('、')}（请运行 npm run build）` : '单文件版与源文件一致');
    process.exitCode = stale.length ? 1 : 0;
  } else {
    for (const out of OUTPUTS) fs.writeFileSync(path.join(ROOT, out), html, 'utf8');
    console.log(`已生成 ${OUTPUTS.join('、')}（${(Buffer.byteLength(html) / 1024).toFixed(0)} KB，${moduleOrder().length} 个模块）`);
  }
}
