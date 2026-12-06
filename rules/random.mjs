// 规则层用到的随机工具：房间号等编号、按概率判定、随机抽样。

import { idRand, miscRand, ruleRand, secureRand, shuffle } from '../core/random.mjs';

const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** 编号（日志、裁定、申请、对局记录、房间号）。 */
export function randomCode(len = 6, rand = idRand) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += CODE_CHARS[Math.floor(rand() * CODE_CHARS.length)];
  }
  return out;
}

/** 凭据（玩家令牌、档案号）：只用不可注入的加密随机数。 */
export function secureCode(len = 16) {
  return randomCode(len, secureRand);
}

export const ruleChance = p => ruleRand() < p;
export const miscChance = p => miscRand() < p;

export const sample = (arr, k) => shuffle(arr, ruleRand).slice(0, k);
