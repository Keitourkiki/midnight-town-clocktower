import { BMR_GROUPS, BMR_ROLES } from './roles.mjs';
import { BMR_GUIDE } from './guide.mjs';
import { bmrApparentAlive } from './common.mjs';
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
    night: BMR_NIGHT,
    steps: {},
    botTargets: bmrBotTargets,
    strictNightInput: true,
  };
}
