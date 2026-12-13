// 剧本与角色登记：规则引擎只通过这里查询角色信息与剧本的夜晚规则，不直接引用某个剧本的数据。
//
// 剧本（edition）提供：
//   id, name
//   roles   { 角色键: [名称, 类别名, 能力, 图标, 默认阵营] }
//   groups  { townsfolk: [...], outsider: [...], minion: [...], demon: [...] }
//   night   { 角色键: { order: [首夜, 其他夜晚], targets?: [首夜, 其他夜晚], notSelf? } }
//   steps   { 角色键: (room, idx) => 裁量点 | null }   夜晚按 order 依次执行
//   可选钩子：wakeSeats、infoRolesTonight、onNightStart、botTargets、actionNote、onSubmit（见 editions/tb/night.mjs）
//   AI 用的证据种类：infoEvidence、publicEvidence、publicEvidenceOf（见 editions/tb/evidence.mjs）
// 角色键、证据种类在所有剧本之间唯一。房间用 room.edition 指定剧本，缺省为暗流涌动。

import { bmrEdition } from '../editions/bmr/edition.mjs';
import { snvEdition } from '../editions/snv/edition.mjs';
import { tbEdition } from '../editions/tb/edition.mjs';

export const DEFAULT_EDITION = 'tb';

// 第一次查询时才建立索引：剧本模块与规则模块互相引用，模块加载阶段不能读对方的常量。
let EDITIONS = null;
let ROLE_INDEX = null;
let INFO_EVIDENCE = null;
let PUBLIC_EVIDENCE = null;
function index() {
  if (!ROLE_INDEX) {
    // 仅登记的剧本暂不开放选择与开局。移除 preview 后自动启用完整的对局契约测试。
    const editions = [tbEdition(), snvEdition(), { ...bmrEdition(), preview: true }];
    EDITIONS = new Map(editions.map(ed => [ed.id, ed]));
    ROLE_INDEX = new Map();
    INFO_EVIDENCE = new Map();
    PUBLIC_EVIDENCE = new Map();
    for (const ed of EDITIONS.values()) {
      for (const [k, def] of Object.entries(ed.infoEvidence || {})) INFO_EVIDENCE.set(k, def);
      for (const [k, f] of Object.entries(ed.publicEvidence || {})) PUBLIC_EVIDENCE.set(k, f);
      for (const [team, keys] of Object.entries(ed.groups)) {
        for (const key of keys) {
          const [name, teamName, ability, icon, align] = ed.roles[key];
          ROLE_INDEX.set(key, { key, edition: ed.id, team, name, teamName, ability, icon, align, night: ed.night?.[key] || null });
        }
      }
    }
  }
  return ROLE_INDEX;
}

/** 按登记顺序返回剧本。大厅仅列出已开放的剧本。 */
export function allEditions({ playableOnly = false } = {}) {
  index();
  const editions = [...EDITIONS.values()];
  return playableOnly ? editions.filter(ed => !ed.preview) : editions;
}

export function editionById(id) {
  index();
  return EDITIONS.get(id) || EDITIONS.get(DEFAULT_EDITION);
}

/** 房间所用的剧本。 */
export function editionOf(room) {
  return editionById(room?.edition);
}

/** 角色定义 { key, edition, team, name, teamName, ability, icon, align, night }；未知角色为 null。 */
export function roleDef(key) {
  return index().get(key) || null;
}

/** 按显示名查角色键（各剧本的角色名互不重复）；找不到为 null。 */
export function roleKeyByName(name) {
  for (const def of index().values()) if (def.name === name) return def.key;
  return null;
}

/** 'townsfolk' | 'outsider' | 'minion' | 'demon' | null */
export function roleTeam(key) {
  return roleDef(key)?.team || null;
}

/** 角色的默认阵营 'good' | 'evil' | null。座位的实际阵营见 rules/seats.mjs 的 alignOf。 */
export function roleAlign(key) {
  return roleDef(key)?.align || null;
}

export function roleName(key) {
  return roleDef(key)?.name || '未知';
}

/** 房间剧本的角色表与分组（与 ROLES / ROLE_GROUPS 同样的结构）。 */
export function scriptRoles(room) {
  return editionOf(room).roles;
}

export function scriptGroups(room) {
  return editionOf(room).groups;
}

/** 私密信息种类的定义 { holds, miss?, timed? }；未登记为 null。 */
export function infoEvidence(k) {
  index();
  return INFO_EVIDENCE.get(k) || null;
}

/** 公开事件种类的似然函数；未登记为 null。 */
export function publicEvidence(k) {
  index();
  return PUBLIC_EVIDENCE.get(k) || null;
}

/** 某个能力今夜需要选择的玩家数（第 1 夜为首夜）。 */
export function getNightRequiredCount(role, day) {
  const t = roleDef(role)?.night?.targets;
  return t ? t[day >= 2 ? 1 : 0] : 0;
}

/** 今夜按顺序执行的步骤（有夜间步骤、且今夜顺序号不为 0 的角色）。 */
export function nightOrder(room) {
  const ed = editionOf(room);
  const k = room.day === 1 ? 0 : 1;
  // "开局得知"类角色（钟表匠、镜像双子）只在首夜行动；游戏中途获得的人当晚也要行动（按首夜的顺序号插入）。
  const gainedTonight = key => k === 1 && ed.startKnowing?.has(key) && room.seats.some(s => s.abilityFrom === room.day && (s.ability ?? s.role) === key);
  const num = (key, m) => (m.order[k] > 0 ? m.order[k] : m.order[0]);
  return Object.entries(ed.night || {})
    .filter(([key, m]) => (m.order[k] > 0 || gainedTonight(key)) && ed.steps[key])
    .sort((a, b) => num(...a) - num(...b))
    .map(([key]) => key);
}
