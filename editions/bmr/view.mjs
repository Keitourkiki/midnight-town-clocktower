import { roleName } from '../../rules/registry.mjs';
import { bmrDemonChoice } from './meta.mjs';

export function bmrSelfIdentity(room, i) {
  if (room.seats[i]?.role === 'lunatic' && room.bmrLunaticDemon) {
    return { role: room.bmrLunaticDemon, align: 'evil' };
  }
}

export function bmrViewerExtras(room, i) {
  if (room.phase === 'end') return;
  const self = bmrSelfIdentity(room, i);
  if (!self) return;
  const s = room.seats[i];
  if (room.phase === 'night' && !room.night && s.alive && !s.nightDone) {
    const choice = bmrDemonChoice(room, i, self.role);
    const action = choice ? `请选择 ${choice.players} 名玩家${choice.optional ? '，也可不选' : ''}。` : '今夜无需手动选人，请确认闭眼。';
    self.nightPrompt = `【${roleName(self.role)}】${action}`;
  }
  return self;
}
