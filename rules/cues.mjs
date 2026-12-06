// 日志的过场动画标记（log.cue）：前端只按这个标记播放过场动画，不再自己匹配日志文字。
//
// 取值：
//   'reveal:<角色键>'  开局告知身份（播放该角色的动画，配全文）
//   'baron'            男爵带来外来者（配固定文字）
//   'end'              终局揭晓（酒鬼揭晓 + 复盘）
//   其他角色/事件键    'poisoner'、'empath'、'execute'……（配去掉前缀的文字）
//   null               不播放
//
// 写日志时直接给出（addLog 的 opts.cue）。这里的 cueFromText 是 v1 前端按文字匹配的规则（逐条、按原先后顺序），
// 只用来给没有 cue 字段的旧日志兜底。v1 的规则在信息里提到别的角色时会放错动画（洗衣妇得知"有一人是【僧侣】"
// 会播放僧侣），新日志不再有这个问题。

import { roleKeyByName } from './registry.mjs';

const PRIVATE_RULES = [
  [t => t.includes('【恶魔首夜信息】') || t.includes('不在场的三个善良身份伪装'), null],
  [t => t.includes('【男爵】能力'), 'baron'],
  [t => t.includes('悄然下毒'), 'poisoner'],
  [t => t.includes('祈祷庇护') || t.includes('【僧侣】'), 'monk'],
  [t => /袭击 \d+ 号|【恶魔传位】/.test(t), 'imp'],
  [t => t.includes('作为明天白天的主人'), 'butler'],
  [t => t.includes('临终查验'), 'ravenkeeper'],
  [t => t.includes('【占卜师') || t.includes('提交占卜目标'), 'fortune'],
  [t => t.includes('【洗衣妇'), 'washerwoman'],
  [t => t.includes('【图书管理员'), 'librarian'],
  [t => t.includes('【调查员'), 'investigator'],
  [t => t.includes('【厨师'), 'chef'],
  [t => t.includes('【共情者'), 'empath'],
  [t => t.includes('【送葬者'), 'undertaker'],
  [t => t.includes('【间谍'), 'spy'],
  [t => t.includes('【红唇女郎'), 'scarlet'],
  [t => t.includes('【士兵】'), 'soldier'],
  [t => t.includes('【镇长】'), 'mayor'],
  [t => t.includes('【说书人信息】') || t.startsWith('📖 说书人告知'), 'check']
];

const SYSTEM_RULES = [
  [t => t.startsWith('🏹'), 'slayer'],
  [t => t.startsWith('⚜ 【贞洁者】') || t.includes('贞洁者神迹'), 'virgin'],
  [t => t.includes('镇长和平胜利'), 'mayor'],
  [t => t.includes('圣徒殉道'), 'saint'],
  [t => t.startsWith('⚔'), 'execute'],
  [t => t.startsWith('🏆'), 'end']
];

/** 由日志文字推出过场动画标记（只看私密日志与系统日志）。 */
export function cueFromText(text, kind) {
  const t = String(text || '');
  if (kind === 'private') {
    const m = t.match(/^你的秘密身份是【([^】]+)】/);
    const key = m && roleKeyByName(m[1]);
    if (key) return `reveal:${key}`;
    for (const [test, cue] of PRIVATE_RULES) if (test(t)) return cue;
    return null;
  }
  if (kind === 'system') {
    for (const [test, cue] of SYSTEM_RULES) if (test(t)) return cue;
  }
  return null;
}
