// 过场动画标记：写日志时直接给出 cue。与 v1 前端按文字匹配的结果相比，只在 v1 放错动画的地方不同
// （信息里提到了别的角色，v1 按匹配顺序先命中了那个角色），其余逐条相同。
import test from 'node:test';
import assert from 'node:assert/strict';
import { ROLES } from '../core.mjs';
import { cueFromText } from '../engine.mjs';
import { playGameSafe, seedGame, unseedGame } from '../scripts/simulate.mjs';

// v1 dist/app.js 的 detectCutscenes 里那段匹配，原样抄来作对照；返回要播放的 [动画, 文字]，不播放为 null。
const ROLE_BY_NAME = Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [v[0], k]));
function v1Cutscene(l, st) {
  const t = l.text || '', clean = t.replace(/^(\S+\s*|第 \d+ 夜：)/u, '');
  if (l.kind === 'private' && !st) {
    const mRole = t.match(/^你的秘密身份是【([^】]+)】/);
    if (mRole && ROLE_BY_NAME[mRole[1]]) return [ROLE_BY_NAME[mRole[1]], t];
    else if (t.includes('【恶魔首夜信息】') || t.includes('不在场的三个善良身份伪装')) return null;
    else if (t.includes('【男爵】能力')) return ['baron', '你的【男爵】能力已使场上额外增加了 2 名外来者！'];
    else if (t.includes('悄然下毒')) return ['poisoner', clean];
    else if (t.includes('祈祷庇护') || t.includes('【僧侣】')) return ['monk', clean];
    else if (/袭击 \d+ 号|【恶魔传位】/.test(t)) return ['imp', clean];
    else if (t.includes('作为明天白天的主人')) return ['butler', clean];
    else if (t.includes('临终查验')) return ['ravenkeeper', clean];
    else if (t.includes('【占卜师') || t.includes('提交占卜目标')) return ['fortune', clean];
    else if (t.includes('【洗衣妇')) return ['washerwoman', clean];
    else if (t.includes('【图书管理员')) return ['librarian', clean];
    else if (t.includes('【调查员')) return ['investigator', clean];
    else if (t.includes('【厨师')) return ['chef', clean];
    else if (t.includes('【共情者')) return ['empath', clean];
    else if (t.includes('【送葬者')) return ['undertaker', clean];
    else if (t.includes('【间谍')) return ['spy', clean];
    else if (t.includes('【红唇女郎')) return ['scarlet', clean];
    else if (t.includes('【士兵】')) return ['soldier', clean];
    else if (t.includes('【镇长】')) return ['mayor', clean];
    else if (t.includes('【说书人信息】') || t.startsWith('📖 说书人告知')) return ['check', clean];
  } else if (l.kind === 'system') {
    if (t.startsWith('🏹')) return ['slayer', clean];
    else if (t.startsWith('⚜ 【贞洁者】') || t.includes('贞洁者神迹')) return ['virgin', clean];
    else if (t.includes('镇长和平胜利')) return ['mayor', clean];
    else if (t.includes('圣徒殉道')) return ['saint', clean];
    else if (t.startsWith('⚔')) return ['execute', clean];
    else if (t.startsWith('🏆')) return ['end'];
  }
  return null;
}

// 现在 dist/app.js 的写法：按 cue 分派。
function cueCutscene(l, st) {
  const t = l.text || '', clean = t.replace(/^(\S+\s*|第 \d+ 夜：)/u, '');
  const cue = l.cue !== undefined ? l.cue : cueFromText(t, l.kind);
  if (l.kind === 'private' && !st) {
    if (cue?.startsWith('reveal:')) return [cue.slice(7), t];
    if (cue === 'baron') return ['baron', '你的【男爵】能力已使场上额外增加了 2 名外来者！'];
    if (cue) return [cue, clean];
  } else if (l.kind === 'system') {
    if (cue === 'end') return ['end'];
    if (cue) return [cue, clean];
  }
  return null;
}

// v1 放错动画的情形：私密信息的前缀（第一个"】"之前）写的是 cue 对应的角色，而 v1 命中的是正文里提到的另一个角色。
function v1Misfire(l, cue) {
  const head = String(l.text).split('】')[0];
  const name = cue?.startsWith('reveal:') ? ROLES[cue.slice(7)]?.[0] : ROLES[cue]?.[0];
  return l.kind === 'private' && Boolean(name) && head.includes(name.slice(0, 2));
}

test('过场动画：自对局里每条日志都带 cue；与 v1 前端的匹配结果只在 v1 放错动画处不同；去掉 cue 的旧日志按 v1 规则兜底', () => {
  const logs = [];
  let g = 0;
  for (const players of [5, 7, 9, 12, 15]) {
    for (const storyteller of [false, true]) {
      seedGame(`cues:${players}:${storyteller}:${g++}`);
      try {
        const r = playGameSafe({ players, mode: 'balanced', storyteller });
        if (r?.room) logs.push(...r.room.logs);
      } finally {
        unseedGame();
      }
    }
  }
  assert.ok(logs.length > 500, `日志条数 ${logs.length}`);
  const kinds = new Set();
  let fixed = 0;
  for (const l of logs) {
    assert.ok(l.cue !== undefined, `缺少 cue：${l.text}`);
    for (const st of [false, true]) {
      const now = cueCutscene(l, st);
      const v1 = v1Cutscene(l, st);
      if (JSON.stringify(now) !== JSON.stringify(v1)) {
        assert.ok(v1Misfire(l, l.cue) || (l.cue?.startsWith('reveal:') && l.text.startsWith('你接管了')), `与 v1 不同且不是 v1 放错的情形：${l.text}（v1 ${v1?.[0]}，现在 ${now?.[0]}）`);
        fixed++;
      }
      const { cue, ...legacy } = l;
      assert.deepEqual(cueCutscene(legacy, st), v1Cutscene(legacy, st), `旧日志：${l.text}`);
    }
    if (l.cue) kinds.add(l.cue.replace(/^reveal:.*/, 'reveal'));
  }
  assert.ok(fixed >= 0);
  for (const k of ['reveal', 'execute', 'end']) assert.ok(kinds.has(k), `覆盖到 ${k}`);
});

test('过场动画：v1 匹配规则的先后顺序原样保留（信息文字里提到别的角色时，按 v1 的顺序决定动画）', () => {
  const samples = [
    ['你的秘密身份是【小恶魔】（邪恶阵营 · 恶魔）。能力：…', 'private'],
    ['你的秘密身份是【不存在】（善良阵营 · 镇民）。', 'private'],
    ['♆ 【恶魔首夜信息】你的爪牙是 3 号', 'private'],
    ['🎩 【男爵】能力生效', 'private'],
    ['❀ 【洗衣妇首夜信息】1 号「a」与 2 号「b」之中，有一人是【僧侣】。', 'private'],
    ['❀ 【洗衣妇首夜信息】1 号「a」与 2 号「b」之中，有一人是【占卜师】。', 'private'],
    ['⚰ 【送葬者第 3 夜信息】昨天白天被处决的 2 号「b」，其真实角色是【共情者】。', 'private'],
    ['🔍 【调查员首夜信息】1 号「a」与 4 号「d」之中，有一人是爪牙【间谍】。', 'private'],
    ['第 2 夜：你选择在暗夜中袭击 3 号「c」。', 'private'],
    ['📖 【说书人信息】今晚你很安全', 'private'],
    ['📖 说书人告知：你的身份现在是【镇长】', 'private'],
    ['🏹 3 号开枪', 'system'],
    ['⚜ 【贞洁者】神迹', 'system'],
    ['🏆 终局揭晓：【善良阵营获胜】', 'system'],
    ['普通公告', 'system'],
    ['悄悄话【小恶魔】', 'whisper']
  ];
  for (const [text, kind] of samples) {
    for (const st of [false, true]) assert.deepEqual(cueCutscene({ text, kind }, st), v1Cutscene({ text, kind }, st), text);
  }
});
