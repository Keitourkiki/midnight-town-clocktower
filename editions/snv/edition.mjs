// 梦殒春宵（Sects & Violets）的剧本定义。规则引擎通过 rules/registry.mjs 读取。

import {
  applyBarberSwap, barberSeats, barberStep, cerenovusStep, eviltwinStep, fangguStep, nodashiiStep, philosopherStep, pithagStep,
  snakecharmerStep, snvApplyDecision, sweetheartSeats, sweetheartStep, vigormortisStep, vortoxStep, witchStep
} from './act.mjs';
import { snvExtraPoisoned } from './common.mjs';
import { SNV_INFO_EVIDENCE, SNV_PUBLIC_EVIDENCE, snvPublicEvidence, snvWorldFacts, snvWorldPrior, snvWorlds } from './evidence.mjs';
import { SNV_DAY, autoKlutz, klutzAfterExecute, klutzHoldsNight, klutzTimer, klutzTimerAt, snvApplyLlmTask, snvLlmTaskAt, snvLlmTaskTimer } from './day.mjs';
import { madCase, madToday, madnessSummary, putMadOnBlock, snvMadAtDusk } from './madness.mjs';
import { snvViewerExtras } from './view.mjs';
import { SNV_WIN_MODEL } from './winmodel.mjs';
import { endDay } from '../../rules/day.mjs';
import { SNV_GUIDE } from './guide.mjs';
import {
  SNV_REMINDER_WHILE, snvBlocksGoodWin, snvOnDeath, snvOnDusk, snvOnExecute, snvOnInfoGiven, snvOnNominate, snvOnRoleChange, snvOnVotesDone
} from './hooks.mjs';
import {
  clockmakerDecision, dreamerDecision, flowergirlDecision, jugglerDecision, mathematicianDecision, oracleDecision, sageDecision,
  seamstressDecision, towncrierDecision
} from './info.mjs';
import { START_KNOWING, SNV_NIGHT, snvActionNote, snvBotTargets, snvNightPrompt } from './meta.mjs';
import { SNV_GROUPS, SNV_ROLES } from './roles.mjs';
import { snvDescribeSetup, snvIsStandard, snvOnSetup, snvPlanSetup, snvValidateSetup } from './setup.mjs';

const WAKE_TEXT = {
  barber: '【理发师】理发师死了：你可以点选两名玩家（不能是另一个恶魔，可以是你自己）交换角色，也可以直接提交不交换。',
  dreamer: '【筑梦师】你刚获得筑梦师的能力：请点选一名其他玩家。',
  snakecharmer: '【舞蛇人】你刚获得舞蛇人的能力：请点选一名存活的玩家。',
  seamstress: '【女裁缝】你刚获得女裁缝的能力：可以点选两名其他玩家比较阵营，也可以直接提交不使用。'
};

const BOT_LINES = [
  '大家先把昨晚的信息对一下，注意诺-达鲺和亡骨魔会让镇民中毒。',
  '如果有人被洗脑师要求疯狂，今天的跳身份不一定可信，先听听再说。',
  '涡流可能在场：今天最好处决一个人，别让白天白白过去。',
  '数学家、神谕者的数字很有用，有的话不妨公屏给点提示。'
];

/** 真人说书人按违反疯狂处决（魔典工具 mad_execute）：处决后直接入夜，算作今天的处决。 */
function madExecuteTool(room, i) {
  if (room.phase !== 'day') throw new Error('只能在白天自由讨论阶段按违反疯狂处决（投票进行中请先结束投票）');
  if (!Number.isInteger(i) || !room.seats[i]) throw new Error('请选择一名玩家');
  if (!madToday(room).some(m => m.seat === i)) throw new Error('这名玩家今天没有被要求"疯狂"');
  const why = madCase(room, i)?.why || '说书人判定没有做到疯狂';
  putMadOnBlock(room, i, why);
  endDay(room);
  return `按违反疯狂处决 ${i + 1}号（${why}）`;
}

let SNV_EDITION = null;
export function snvEdition() {
  if (!SNV_EDITION) {
    SNV_EDITION = {
      id: 'snv',
      name: '梦殒春宵',
      roles: SNV_ROLES,
      groups: SNV_GROUPS,
      guide: SNV_GUIDE,
      madness: true,
      night: SNV_NIGHT,
      startKnowing: START_KNOWING,
      steps: {
        philosopher: philosopherStep, snakecharmer: snakecharmerStep, eviltwin: eviltwinStep, witch: witchStep,
        cerenovus: cerenovusStep, pithag: pithagStep, fanggu: fangguStep, nodashii: nodashiiStep, vortox: vortoxStep,
        vigormortis: vigormortisStep, barber: barberStep, sweetheart: sweetheartStep, sage: sageDecision,
        clockmaker: clockmakerDecision, dreamer: dreamerDecision, seamstress: seamstressDecision, mathematician: mathematicianDecision,
        flowergirl: flowergirlDecision, towncrier: towncrierDecision, oracle: oracleDecision, juggler: jugglerDecision
      },
      wakeSeats: {
        barber: room => barberSeats(room),
        sweetheart: room => sweetheartSeats(room),
        sage: room => Object.keys(room.night.sageKilled || {}).map(Number)
      },
      infoRolesTonight: room => (room.day === 1
        ? ['clockmaker', 'dreamer', 'seamstress', 'mathematician']
        : ['dreamer', 'flowergirl', 'towncrier', 'oracle', 'seamstress', 'juggler', 'mathematician']),
      // 梦殒春宵的 AI 说书人局：每晚（含首夜）至少 15 秒加 0–5 秒随机。
      nightPace: { fromNight: 1, minMs: 15000, jitterMs: 5000 },
      // AI 的公开信念：证据种类、带"是不是涡流"类型的世界、公开的局面事实（editions/snv/evidence.mjs）。
      infoEvidence: SNV_INFO_EVIDENCE,
      publicEvidence: SNV_PUBLIC_EVIDENCE,
      publicEvidenceOf: snvPublicEvidence,
      worlds: snvWorlds,
      worldFacts: snvWorldFacts,
      worldPrior: snvWorldPrior,
      winModel: SNV_WIN_MODEL,
      botTargets: snvBotTargets,
      actionNote: snvActionNote,
      nightPrompt: snvNightPrompt,
      wakePrompt: w => WAKE_TEXT[w.role] || null,
      extraPoisoned: snvExtraPoisoned,
      onDeath: snvOnDeath,
      onNominate: snvOnNominate,
      onVotesDone: snvOnVotesDone,
      onExecute: snvOnExecute,
      onDusk: snvOnDusk,
      blocksGoodWin: snvBlocksGoodWin,
      onInfoGiven: snvOnInfoGiven,
      applyDecision: snvApplyDecision,
      dayAbilities: SNV_DAY,
      beforeDusk: room => {
        autoKlutz(room);
        snvMadAtDusk(room);
      },
      afterExecute: klutzAfterExecute,
      holdNight: klutzHoldsNight,
      timerAt: room => {
        const xs = [klutzTimerAt(room), snvLlmTaskAt(room)].filter(x => x != null);
        return xs.length ? Math.min(...xs) : null;
      },
      runTimer: room => klutzTimer(room) || snvLlmTaskTimer(room),
      // 服务端大模型任务（艺术家自由提问的翻译、博学者的陈述提议）：结果、白天结束时退回模板。
      applyLlmTask: snvApplyLlmTask,
      flushLlmTasks: room => snvLlmTaskTimer(room, true),
      anyPhaseAbilities: new Set(['klutz']),
      onRoleChange: snvOnRoleChange,
      reminderWhile: SNV_REMINDER_WHILE,
      stTools: { mad_execute: madExecuteTool },
      stView: room => ({ madness: madnessSummary(room), klutz: room.klutzPending ? { seat: room.klutzPending.seat, deadline: room.klutzPending.deadline ?? null } : null }),
      botLines: BOT_LINES,
      viewerExtras: snvViewerExtras,
      onDawn: room => { if (room.klutzPending && room.seats[room.klutzPending.seat]?.occupantType !== 'human') autoKlutz(room); },
      planSetup: snvPlanSetup,
      validateSetup: snvValidateSetup,
      describeSetup: snvDescribeSetup,
      isStandardSetup: snvIsStandard,
      onSetup: snvOnSetup,
      applyBarberSwap
    };
  }
  return SNV_EDITION;
}
