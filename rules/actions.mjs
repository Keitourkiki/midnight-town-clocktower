// 玩家操作的统一入口：按 type 分发到各阶段的状态函数。

import { sendChatState, sendWhisperState } from './chat.mjs';
import { editionOf } from './registry.mjs';
import {
  advanceDayState, castVoteState, dayAbilityState, declareState, nominateState, reportState, setEditionState, slayerShotState
} from './day.mjs';
import { submitFeedbackState } from './history.mjs';
import { submitNightActionState, submitWakeChoiceState } from './night.mjs';
import {
  claimHostState, claimSeatState, claimStorytellerState, cleanProfileId, ensureRoomFields, findSeatByToken,
  hostJoinRequestState, joinRoomState, leaveRoomState, setSeatCountState, toggleFillBotsState,
  toggleReadyState
} from './room.mjs';
import { startGameState, storytellerSetupState } from './setup.mjs';
import {
  setStorytellerConfigState, storytellerAutoState, storytellerDecideState, storytellerToolState
} from './st-tools.mjs';

export function applyAction(room, action, b = {}, playerToken) {
  ensureRoomFields(room);
  const profileId = cleanProfileId(b.profileId);
  if (profileId) {
    const idx = findSeatByToken(room, playerToken);
    if (idx !== -1 && room.phase === 'lobby') room.seats[idx].profileId = profileId;
  }
  const p = { ...b, playerToken, targetSeat: Number(b.targetSeat), seatCount: Number(b.seatCount), yes: Boolean(b.yes), force: Boolean(b.force), senderName: b.name };
  const fn = {
    join: joinRoomState, leave: leaveRoomState, claim_seat: claimSeatState, claim_storyteller: claimStorytellerState,
    set_seat_count: setSeatCountState, ready: toggleReadyState, toggle_bots: toggleFillBotsState, claim_host: claimHostState,
    start: startGameState, night_action: submitNightActionState, night_wake: submitWakeChoiceState, slayer_shot: slayerShotState, nominate: nominateState,
    vote: castVoteState, advance: advanceDayState, chat: sendChatState, whisper: sendWhisperState,
    st_config: setStorytellerConfigState, st_setup: storytellerSetupState, st_decide: storytellerDecideState,
    st_auto: storytellerAutoState, st_tool: storytellerToolState, feedback: submitFeedbackState,
    join_request: hostJoinRequestState, set_edition: setEditionState, day_ability: dayAbilityState, declare: declareState, report: reportState,
    declare_public: editionOf(room).publicDeclare
  }[action];
  if (!fn) throw new Error(`未知操作: ${action}`);
  if (action === 'join') p.preferredSeat = b.preferredSeat;
  if (action === 'join_request') p.approve = b.approve !== false;
  fn(room, p);
  if (profileId && room.phase === 'lobby') {
    const idx = findSeatByToken(room, playerToken);
    if (idx !== -1) room.seats[idx].profileId = profileId;
  }
}
