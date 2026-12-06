// 终局复盘：阵营、高光与时间线。

import { ROLES } from '../editions/tb/roles.mjs';
import { getTrueRoleDisplayName } from './seats.mjs';

export function buildGameReview(room) {
  const winAlign = String(room.winner || '').includes('邪恶') ? 'evil' : 'good';
  const roster = room.seats.map((s, i) => {
    const meta = ROLES[s.role] || ['旅人', '镇民', '', '✧', 'good'];
    const align = meta[4];
    const won = align === winAlign;
    let score = (won ? 55 : 28) + (s.alive ? 10 : 0);
    const highlights = [];

    if (s.slayerHit) { score += 45; highlights.push('🏹 猎手一箭诛魔'); }
    else if (s.slayerUsed && s.role !== 'slayer') { score += 14; highlights.push('🎭 伪装猎手开枪'); }
    else if (s.slayerUsed) { score += 8; highlights.push('🏹 亮出猎手开枪试探'); }

    if (s.role === 'imp' && won) { score += 28; highlights.push('♆ 暗夜恶魔统御全局'); }
    const led = room.ledger || [];
    if (led.some(e => e.t === 'scarlet' && e.seat === i)) { score += 36; highlights.push('💋 红唇女郎临危继位'); }
    if (led.some(e => e.t === 'starpass' && e.seat === i)) { score += 30; highlights.push('♆ 承接恶魔自刀传位'); }
    const monkSaves = led.filter(e => e.t === 'saved' && e.by === 'monk').length;
    if (s.role === 'monk' && monkSaves) { score += 34; highlights.push('☸ 圣光庇护挡下死劫'); }
    if (led.some(e => e.t === 'saved' && e.by === 'soldier' && e.seat === i)) { score += 30; highlights.push('♜ 坚盾硬抗恶魔夜袭'); }
    if (led.some(e => e.t === 'saved' && e.by === 'mayor' && e.seat === i)) { score += 26; highlights.push('♛ 镇长气运弹开夜袭'); }
    if (s.role === 'mayor' && String(room.winner || '').includes('镇长和平胜利')) { score += 45; highlights.push('♛ 达成镇长和平胜利'); }
    if (s.role === 'virgin' && led.some(e => e.t === 'virgin')) { score += 26; highlights.push('⚜ 贞洁者能力触发'); }

    const nightActs = room.logs.filter(l => l.kind === 'private' && l.seat === i && l.day >= 1 && !l.text?.startsWith('你的秘密身份') && !l.text?.includes('确认闭眼')).length;
    if (nightActs > 0) {
      score += Math.min(28, nightActs * 7);
      highlights.push(`🔍 完成 ${nightActs} 次暗夜关键行动/查验`);
    }
    if (!highlights.length) highlights.push(won ? '✨ 协同阵营夺取最终胜利' : '🕯 在迷雾博弈中奋战到底');

    const title = s.slayerHit ? '破魔神射手' : (s.role === 'imp' && won) ? '午夜支配者' : won ? '钟楼功勋旅人' : '迷雾探索者';
    return {
      seat: i,
      name: s.name,
      occupantType: s.occupantType,
      role: s.role,
      roleName: getTrueRoleDisplayName(s),
      roleSymbol: meta[3],
      align,
      alive: s.alive,
      won,
      score,
      title,
      highlights
    };
  });

  const sorted = [...roster].sort((a, b) => (b.score - a.score) || ((b.occupantType === 'human') - (a.occupantType === 'human')));
  const mvp = sorted[0] || null;
  const timeline = room.logs
    .filter(l => l.kind === 'system' || (l.kind === 'private' && !l.text?.startsWith('你的秘密身份') && !l.text?.includes('确认闭眼')))
    .slice(-60)
    .map(l => ({
      day: l.day || 0,
      phase: l.phase,
      time: l.time,
      seat: l.seat,
      text: l.seat != null ? `【${l.seat + 1}号 ${room.seats[l.seat]?.name || ''}】${l.text}` : l.text
    }));

  const decisions = (room.stLog || []).map(d => ({
    day: d.day,
    title: d.title,
    chosen: d.chosen,
    recommended: d.recommended,
    by: d.by,
    pAfter: d.pAfter ?? null
  }));
  return { winner: room.winner, winAlign, mvp, roster, timeline, decisions, setup: room.setupSummary || null };
}
