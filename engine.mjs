// 午夜镇规则引擎的入口（门面）：房间状态机、夜晚结算、投票处决、视角过滤。实现在 rules/ 与 editions/ 下，
// 这里只做转发，导出名字与 v1 相同。服务端与浏览器共用。
export { getNightRequiredCount, roleDef, editionOf, editionById, allEditions, scriptRoles, scriptGroups, DEFAULT_EDITION } from './rules/registry.mjs';
export { isHealthy } from './rules/status.mjs';
export { reminders, stPoisonSeat, protectedSeat, redHerringSeat, masterOf } from './rules/reminders.mjs';
export { getApparentRole, getTrueRoleDisplayName, abilityOf, alignOf, hasAbility, setCharacter } from './rules/seats.mjs';
export { randomCode, secureCode } from './rules/random.mjs';
export { addLog, isGamePrivateLog } from './rules/log.mjs';
export { cueFromText } from './rules/cues.mjs';
export { PRESET_ROOMS, resolvePreset } from './rules/presets.mjs';
export {
  BOT_NAMES, SEAT_SYMBOLS, createRoomState, findSeatByToken, isStorytellerToken, setSeatCountState,
  joinRoomState, hostJoinRequestState, leaveRoomState, claimSeatState, claimStorytellerState, ensureRoomFields,
  toggleReadyState, toggleFillBotsState, hostPresent, claimHostState
} from './rules/room.mjs';
export { applyAction } from './rules/actions.mjs';
export { historyKey, scrubNames, buildGameRecord, submitFeedbackState } from './rules/history.mjs';
export { buildGameReview } from './rules/review.mjs';
export { startGameState, storytellerSetupState } from './rules/setup.mjs';
export { submitNightActionState, submitWakeChoiceState, releaseDawn, nextTimerAt, runTimers, WAKE_MS, nightChoiceFor, isRichChoice } from './rules/night.mjs';
export { applyAdvisorResult, applyLlmTaskResult, llmTasksOf } from './rules/decision.mjs';
export {
  setStorytellerConfigState, storytellerDecideState, storytellerAutoState, storytellerToolState
} from './rules/st-tools.mjs';
export { checkWin, winAlignOf } from './rules/win.mjs';
export { slayerShotState, nominateState, castVoteState, finishVote, advanceDayState } from './rules/day.mjs';
export { sendChatState, sendWhisperState } from './rules/chat.mjs';
export {
  buildStorytellerView, buildNightPromptForRole, publicLogFields, sanitizeRoomForViewer, wakePrompt, editionViewerExtras, grimoireReminders, nightPendingCount, frozenSelfOf
} from './rules/view.mjs';
