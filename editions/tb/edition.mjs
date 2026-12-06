// 暗流涌动（Trouble Brewing）的剧本定义：规则引擎通过 rules/registry.mjs 读取这里的角色、夜晚顺序与夜间步骤。

import {
  NIGHT_META, NIGHT_PACE, NIGHT_STEPS, WAKE_SEATS, actionNote, botTargets, infoRolesTonight, onNightStart, onSubmit, tbWakePrompt
} from './night.mjs';
import { TB_INFO_EVIDENCE, TB_PUBLIC_EVIDENCE, tbPublicEvidence } from './evidence.mjs';
import { TB_GUIDE } from './guide.mjs';
import { ROLES, ROLE_GROUPS } from './roles.mjs';

let EDITION = null;
// 用函数而不是顶层常量：本模块与规则模块互相引用，加载顺序不同时顶层常量可能读到还没初始化的绑定。
export function tbEdition() {
  if (!EDITION) {
    EDITION = {
      id: 'tb',
      name: '暗流涌动',
      roles: ROLES,
      groups: ROLE_GROUPS,
      guide: TB_GUIDE,
      night: NIGHT_META,
      steps: NIGHT_STEPS,
      wakeSeats: WAKE_SEATS,
      nightPace: NIGHT_PACE,
      wakePrompt: tbWakePrompt,
      infoRolesTonight,
      onNightStart,
      botTargets,
      actionNote,
      onSubmit,
      infoEvidence: TB_INFO_EVIDENCE,
      publicEvidence: TB_PUBLIC_EVIDENCE,
      publicEvidenceOf: tbPublicEvidence
    };
  }
  return EDITION;
}
