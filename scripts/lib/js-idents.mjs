// 粗略的 JavaScript 词法扫描：列出代码里引用到的标识符（跳过注释、字符串、模板文字的文本部分、正则、属性访问与对象字面量的键）。
// 只供仓库自检使用（模块是否漏写 import），不是完整的解析器：局部变量、参数也会被列出来。
const REGEX_AFTER_KW = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
export function codeIdents(code) {
  const ids = new Set();
  const n = code.length;
  let i = 0;
  let mode = 'code';
  let depth = 0;
  const tplStack = [];
  let last = ''; // 上一个有效记号：'id:名字' / 'num' / 'str' / 其他标点
  const prevNonSpace = k => { while (k >= 0 && /\s/.test(code[k])) k--; return k; };
  while (i < n) {
    const c = code[i];
    if (mode === 'tpl') {
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { mode = 'code'; i++; last = 'str'; continue; }
      if (c === '$' && code[i + 1] === '{') { tplStack.push(depth); depth++; mode = 'code'; i += 2; last = '{'; continue; }
      i++;
      continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && code[i + 1] === '/') { while (i < n && code[i] !== '\n') i++; continue; }
    if (c === '/' && code[i + 1] === '*') { const e = code.indexOf('*/', i + 2); i = e === -1 ? n : e + 2; continue; }
    if (c === "'" || c === '"') {
      i++;
      while (i < n && code[i] !== c) { if (code[i] === '\\') i++; if (code[i] === '\n') throw new Error(`字符串未闭合：${code.slice(Math.max(0, i - 40), i)}`); i++; }
      i++;
      last = 'str';
      continue;
    }
    if (c === '`') { mode = 'tpl'; i++; continue; }
    if (c === '/') {
      const kw = last.startsWith('id:') && REGEX_AFTER_KW.has(last.slice(3));
      const isDiv = !kw && (last.startsWith('id:') || last === 'num' || last === 'str' || last === ')' || last === ']' || last === '}');
      if (!isDiv) {
        i++;
        let cls = false;
        while (i < n) {
          if (code[i] === '\\') { i += 2; continue; }
          if (code[i] === '\n') throw new Error(`正则未闭合：${code.slice(Math.max(0, i - 40), i)}`);
          if (code[i] === '[') cls = true;
          else if (code[i] === ']') cls = false;
          else if (code[i] === '/' && !cls) break;
          i++;
        }
        i++;
        while (i < n && /[a-z]/.test(code[i])) i++;
        last = 'str';
        continue;
      }
      i++;
      last = '/';
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(code[i + 1] || ''))) {
      while (i < n && /[\w.]/.test(code[i])) i++;
      last = 'num';
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(code[j])) j++;
      const name = code.slice(i, j);
      const p = prevNonSpace(i - 1);
      const member = p >= 0 && code[p] === '.' && !(p >= 2 && code[p - 1] === '.' && code[p - 2] === '.');
      // 对象字面量的键 `{ a: 1, b: 2 }`：前一个记号是 { 或 ,，后面紧跟单个冒号
      let q = j;
      while (q < n && /[ \t]/.test(code[q])) q++;
      const objKey = (last === '{' || last === ',') && code[q] === ':' && code[q + 1] !== ':';
      if (!member && !objKey) ids.add(name);
      last = `id:${name}`;
      i = j;
      continue;
    }
    if (c === '{') { depth++; last = '{'; i++; continue; }
    if (c === '}') {
      if (tplStack.length && tplStack[tplStack.length - 1] === depth - 1) { tplStack.pop(); depth--; mode = 'tpl'; i++; continue; }
      depth--; last = '}'; i++; continue;
    }
    last = c;
    i++;
  }
  if (mode !== 'code' || tplStack.length) throw new Error('模板文字未闭合');
  return ids;
}
