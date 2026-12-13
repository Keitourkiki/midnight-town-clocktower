import { BMR_GROUPS, BMR_ROLES } from './roles.mjs';
import { BMR_GUIDE } from './guide.mjs';

export function bmrEdition() {
  return {
    id: 'bmr',
    name: '黯月初升',
    roles: BMR_ROLES,
    groups: BMR_GROUPS,
    guide: BMR_GUIDE,
  };
}
