import { BMR_GROUPS, BMR_ROLES } from './roles.mjs';
import { BMR_GUIDE } from './guide.mjs';
import {
  bmrApplyDecision, bmrAssassinStep, bmrDevilsAdvocateStep, bmrExorcistStep, bmrGodfatherStep,
  bmrPoStep, bmrPukkaActive, bmrPukkaStep,
  bmrShabalothStep, bmrZombuulStep
} from './act.mjs';
import { bmrApparentAlive } from './common.mjs';
import { bmrOnDemonDown, bmrResolveExecution, bmrSettleMastermindDay } from './hooks.mjs';
import { BMR_NIGHT, bmrBotTargets } from './meta.mjs';
import { bmrDescribeSetup, bmrIsStandard, bmrOnSetup, bmrPlanSetup, bmrValidateSetup } from './setup.mjs';

export function bmrEdition() {
  return {
    id: 'bmr',
    name: '黯月初升',
    roles: BMR_ROLES,
    groups: BMR_GROUPS,
    guide: BMR_GUIDE,
    planSetup: bmrPlanSetup,
    validateSetup: bmrValidateSetup,
    describeSetup: bmrDescribeSetup,
    isStandardSetup: bmrIsStandard,
    onSetup: bmrOnSetup,
    apparentAlive: bmrApparentAlive,
    resolveExecution: bmrResolveExecution,
    onDemonDown: bmrOnDemonDown,
    afterDusk: bmrSettleMastermindDay,
    night: BMR_NIGHT,
    steps: {
      godfather: bmrGodfatherStep, devilsadvocate: bmrDevilsAdvocateStep, assassin: bmrAssassinStep,
      exorcist: bmrExorcistStep, zombuul: bmrZombuulStep, pukka: bmrPukkaStep,
      shabaloth: bmrShabalothStep, po: bmrPoStep
    },
    wakeSeats: Object.fromEntries(BMR_GROUPS.demon.map(role => [
      role, (room, seats) => seats.filter(i => room.night?.exorcised !== i)
    ])),
    applyDecision: bmrApplyDecision,
    reminderWhile: { pukka: bmrPukkaActive },
    botTargets: bmrBotTargets,
    strictNightInput: true,
  };
}
