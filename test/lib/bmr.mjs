import { createRoomState } from '../../rules/room.mjs';

// 直接构造已分配身份的房间，测试不需要改写剧本注册状态。
export function bmrTestRoom(roles, day = 2) {
  const room = createRoomState({ code: 'BMR123', seatCount: roles.length, hostName: '甲', hostToken: 'p0' });
  Object.assign(room, {
    edition: 'bmr', phase: 'night', day, setupRoles: [...roles], ledger: [], reminders: [], forecasts: [], stLog: [],
    night: { deaths: [], done: [], outbox: [], pendingInfo: 0, holdUntil: Number.MAX_SAFE_INTEGER }
  });
  room.seats.forEach((s, i) => Object.assign(s, {
    role: roles[i], occupantType: 'human', playerToken: 'p' + i, alive: true, ghostVote: true,
    nightTargets: [], nightChars: [], nightDone: false, bmrOncePer: {}
  }));
  return room;
}
