// 由各剧本的玩法指南数据（editions/*/guide.mjs）生成 docs/玩法指南.md。
//   node scripts/guide.mjs          # 写入
//   node scripts/guide.mjs --check  # 只检查是否最新（不一致时退出码 1）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { allEditions, roleDef } from '../rules/registry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GUIDE_FILE = path.join(ROOT, 'docs', '玩法指南.md');
const TEAM_TITLE = { townsfolk: '镇民', outsider: '外来者', minion: '爪牙', demon: '恶魔' };

export function guideMarkdown() {
  const md = ['# 玩法指南', '', '由 `node scripts/guide.mjs` 从各剧本的指南数据生成（`editions/*/guide.mjs`），与 App 里的"玩法指南""角色图鉴"内容相同。规则以官方规则为准。', ''];
  for (const ed of allEditions()) {
    if (!ed.guide) continue;
    md.push(`## ${ed.guide.title}`, '');
    for (const s of ed.guide.sections) {
      md.push(`### ${s.h}`, '', ...s.items.map(x => `- ${x}`), '');
    }
    md.push('### 角色与提示', '');
    for (const [team, keys] of Object.entries(ed.groups)) {
      md.push(`#### ${TEAM_TITLE[team] || team}`, '');
      for (const k of keys) {
        const r = roleDef(k);
        md.push(`- **${r.icon} ${r.name}**：${r.ability}`, `  - 提示：${ed.guide.tips[k] || '—'}`);
      }
      md.push('');
    }
  }
  return md.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = guideMarkdown();
  const cur = fs.existsSync(GUIDE_FILE) ? fs.readFileSync(GUIDE_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
  if (process.argv.includes('--check')) {
    console.log(cur === text ? '玩法指南已是最新' : '玩法指南与数据不一致（请运行 node scripts/guide.mjs）');
    process.exitCode = cur === text ? 0 : 1;
  } else {
    fs.writeFileSync(GUIDE_FILE, text);
    console.log(`已写入 ${path.relative(ROOT, GUIDE_FILE)}`);
  }
}
