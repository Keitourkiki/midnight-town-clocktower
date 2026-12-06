// 角色数据与通用工具的入口（门面）：实现在 core/、rules/、editions/ 下，这里只做转发，导出名字与 v1 相同。
// 服务端、浏览器房主模式、单文件版共用，不依赖 DOM 或 Node API。
export {
  setRandomSource, setRandomStreams, seededRandom, secureRand, cryptoRand, setupRand, ruleRand, miscRand,
  idRand, shuffle, pick
} from './core/random.mjs';
export { setClock, clockNow } from './core/clock.mjs';
export { cleanPlayerName } from './core/text.mjs';
export { ROLES, ROLE_GROUPS } from './editions/tb/roles.mjs';
export { roleTeam, roleAlign, roleName } from './rules/registry.mjs';
export { SETUP_TABLE, clampSeatCount, getBaseSetup } from './rules/setup-counts.mjs';
export { isPoisoned } from './rules/status.mjs';
export { poisonedSeat } from './rules/reminders.mjs';
