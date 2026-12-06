// 角色查询：阵营类别、善恶、显示名。

import { ROLES, ROLE_GROUPS } from '../editions/tb/roles.mjs';

const TEAM_BY_ROLE = Object.fromEntries(
  Object.entries(ROLE_GROUPS).flatMap(([team, keys]) => keys.map(k => [k, team]))
);

/** 'townsfolk' | 'outsider' | 'minion' | 'demon' | null */
export function roleTeam(key) {
  return TEAM_BY_ROLE[key] || null;
}

/** 'good' | 'evil' | null */
export function roleAlign(key) {
  return ROLES[key]?.[4] || null;
}

export function roleName(key) {
  return ROLES[key]?.[0] || '未知';
}
