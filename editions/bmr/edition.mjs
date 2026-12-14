import { BMR_WIN_FEATURES, bmrStateFeatures, bmrWinCoefFor } from './winmodel.mjs';
import { BMR_INFO_EVIDENCE, BMR_PUBLIC_EVIDENCE, bmrObservations, bmrPublicEvidence, bmrWorldFacts, bmrWorldPrior, bmrWorlds } from './evidence.mjs';
import { BMR_GROUPS, BMR_ROLES } from './roles.mjs';
import { BMR_GUIDE } from './guide.mjs';
import {
  bmrApplyDecision, bmrAssassinStep, bmrDevilsAdvocateStep, bmrExorcistStep, bmrGodfatherStep,
  bmrLunaticStep, bmrPoStep, bmrPukkaActive, bmrPukkaStep,
  bmrShabalothStep, bmrZombuulStep
} from './act.mjs';
import { bmrApparentAlive } from './common.mjs';
import {
  bmrAutoMoonchild, bmrMoonchildChoose, bmrMoonchildDawn, bmrMoonchildDeath,
  bmrMoonchildSeats, bmrMoonchildStep, bmrMoonchildTimer, bmrPublicDeclare,
  bmrApplyGossip, bmrApplyLlmTask, bmrExpireTasks, bmrTimerAt, bmrGossipStep
} from './day.mjs';
import { bmrApplyTinker, bmrStartNight, bmrTinkerDecision, bmrTinkerTool } from './tinker.mjs';
import {
  bmrGrandmotherStep, bmrChambermaidStep, bmrSailorStep, bmrInnkeeperStep, bmrGamblerStep,
  bmrCourtierStep, bmrCourtierActive, bmrUntilDusk, bmrProfessorStep
} from './town.mjs';
import {
  bmrOnDawn, bmrOnRevive, bmrRevivedChoice, bmrOnDemonDown, bmrResolveExecution,
  bmrSettleMastermindDay, bmrOnTargetedTonight, bmrOnExecute, bmrMinstrelActive
} from './hooks.mjs';
import { BMR_NIGHT, bmrBotTargets } from './meta.mjs';
import { bmrAfterDeal, bmrDescribeSetup, bmrIsStandard, bmrOnSetup, bmrPlanSetup, bmrValidateSetup } from './setup.mjs';
import { bmrFreezeNight, bmrNightPrompt, bmrSelfIdentity, bmrStView, bmrViewerExtras } from './view.mjs';

// 需求 8.6 按实际选择计数。此处已通过夜序和驱魔筛选，尚未判断能力是否因醉毒失效。
function bmrNightSteps(steps) {
  return Object.fromEntries(Object.entries(steps).map(([role, step]) => [role, (room, i) => {
    const wake = bmrRevivedChoice(room, i, role);
    if (wake) return wake;
    const s = room.seats[i];
    // 教授提交后，沙巴洛斯可能先复活最后一名死者。已提交的选择仍计入唤醒。
    const choice = role === 'professor' || BMR_NIGHT[role].choice?.(room, i);
    if (choice && (s.nightTargets.length || s.nightChars.length)) {
      room.ledger.push({ t: 'bmr_woke', day: room.day, seat: i });
      // 多刀、普卡与刺客要在各自的结算位置处理。侍臣只选角色，没有玩家目标。
      if (!['shabaloth', 'po', 'pukka', 'assassin'].includes(role)) {
        for (const target of s.nightTargets) bmrOnTargetedTonight(room, i, target);
      }
    }
    return step(room, i);
  }]));
}

export function bmrEdition() {
  return {
    id: 'bmr',
    name: '黯月初升',
    roles: BMR_ROLES,
    groups: BMR_GROUPS,
    guide: BMR_GUIDE,
    infoEvidence: BMR_INFO_EVIDENCE,
    observationKind: 'bmr_observation',
    publicEvidence: BMR_PUBLIC_EVIDENCE,
    publicEvidenceOf: bmrPublicEvidence,
    worlds: bmrWorlds,
    worldFacts: bmrWorldFacts,
    worldPrior: bmrWorldPrior,
    winModel: { names: BMR_WIN_FEATURES, features: bmrStateFeatures, coefFor: bmrWinCoefFor },
    planSetup: bmrPlanSetup,
    validateSetup: bmrValidateSetup,
    describeSetup: bmrDescribeSetup,
    isStandardSetup: bmrIsStandard,
    onSetup: bmrOnSetup,
    afterDeal: bmrAfterDeal,
    selfIdentity: bmrSelfIdentity,
    viewerExtras: bmrViewerExtras,
    privateNightDone: true,
    nightPrompt: bmrNightPrompt,
    stView: bmrStView,
    onRevive: bmrOnRevive,
    onDawn(room) { bmrOnDawn(room); bmrObservations(room); bmrMoonchildDawn(room); },
    onDeath: bmrMoonchildDeath,
    dayAbilities: { moonchild: bmrMoonchildChoose },
    anyPhaseAbilities: new Set(['moonchild']),
    beforeDusk: bmrAutoMoonchild,
    holdNight: room => Boolean(room.bmrMoonchildPending?.dusk),
    publicDeclare: bmrPublicDeclare,
    timerAt: bmrTimerAt,
    runTimer: room => bmrMoonchildTimer(room) || bmrExpireTasks(room),
    applyLlmTask: bmrApplyLlmTask,
    flushLlmTasks: room => bmrExpireTasks(room, true),
    onNightStart(room) { bmrFreezeNight(room); bmrStartNight(room); },
    beforeDawn: bmrTinkerDecision,
    announceFirstNightDeaths: true,
    stTools: { tinker_kill: bmrTinkerTool },
    onStTool(room, tool, seat) {
      if (['kill', 'revive', 'poison', 'role'].includes(tool)) {
        room.ledger.push({ t: 'bmr_tool', day: room.day, tool, seat });
      }
    },
    apparentAlive: bmrApparentAlive,
    allowDeadNominees: true,
    resolveExecution: bmrResolveExecution,
    onExecute: bmrOnExecute,
    onDemonDown: bmrOnDemonDown,
    afterDusk: bmrSettleMastermindDay,
    night: BMR_NIGHT,
    steps: bmrNightSteps({
      grandmother: bmrGrandmotherStep, chambermaid: bmrChambermaidStep,
      sailor: bmrSailorStep, innkeeper: bmrInnkeeperStep, gambler: bmrGamblerStep,
      courtier: bmrCourtierStep, professor: bmrProfessorStep,
      moonchild: bmrMoonchildStep,
      gossip: bmrGossipStep,
      lunatic: bmrLunaticStep,
      godfather: bmrGodfatherStep, devilsadvocate: bmrDevilsAdvocateStep, assassin: bmrAssassinStep,
      exorcist: bmrExorcistStep, zombuul: bmrZombuulStep, pukka: bmrPukkaStep,
      shabaloth: bmrShabalothStep, po: bmrPoStep
    }),
    wakeSeats: { moonchild: bmrMoonchildSeats, ...Object.fromEntries(BMR_GROUPS.demon.map(role => [
      role, (room, seats) => seats.filter(i => room.night?.exorcised !== i)
    ])) },
    applyDecision(room, pending, candidate) {
      if (pending.kind === 'bmr_tinker') bmrApplyTinker(room, pending, candidate);
      else if (pending.kind === 'bmr_gossip_truth' || pending.kind === 'bmr_gossip_death') bmrApplyGossip(room, pending, candidate);
      else bmrApplyDecision(room, pending, candidate);
    },
    reminderWhile: {
      pukka: bmrPukkaActive, sailor: bmrUntilDusk, innkeeper: bmrUntilDusk, courtier: bmrCourtierActive,
      goon: (room, r) => room.day <= r.expireAtDusk, minstrel: bmrMinstrelActive
    },
    botTargets: bmrBotTargets,
    strictNightInput: true,
  };
}
