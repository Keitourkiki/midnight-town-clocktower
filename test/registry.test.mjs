// 剧本登记表：暗流涌动迁移到登记表后，角色信息、夜晚顺序与每晚目标数与 v1 的硬编码完全一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import { ROLES, ROLE_GROUPS, roleTeam, roleAlign, roleName } from '../core.mjs';
import { getNightRequiredCount, roleDef, editionOf, scriptRoles, scriptGroups, DEFAULT_EDITION, createRoomState } from '../engine.mjs';
import { nightOrder } from '../rules/registry.mjs';

// v1 engine.mjs 里的写法，原样抄在这里作为对照。P2 唯一有意的改动：守鸦人改为官方流程（夜里死亡后被唤醒再选），
// 夜晚行动阶段不再预选目标。
const V1_FIRST = ['poisoner', 'washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortune', 'butler', 'spy'];
const V1_OTHER = ['poisoner', 'monk', 'imp', 'ravenkeeper', 'empath', 'fortune', 'undertaker', 'butler', 'spy'];
function v1Required(role, day) {
  if (role === 'fortune') return 2;
  if (role === 'poisoner') return 1;
  if (role === 'butler') return 1;
  if (role === 'monk' && day >= 2) return 1;
  if (role === 'imp' && day >= 2) return 1;
  return 0;
}

test('登记表：暗流涌动的夜晚顺序、每晚目标数与 v1 一致（守鸦人除外）', () => {
  const room = createRoomState({ code: 'REG001', hostName: 'h', hostToken: 'p_reg_host', seatCount: 7 });
  assert.equal(room.edition, DEFAULT_EDITION);
  assert.deepEqual(nightOrder({ ...room, day: 1 }), V1_FIRST);
  for (const day of [2, 3, 7]) assert.deepEqual(nightOrder({ ...room, day }), V1_OTHER);
  for (const role of Object.keys(ROLES)) for (const day of [1, 2, 5]) {
    assert.equal(getNightRequiredCount(role, day), v1Required(role, day), `${role} 第 ${day} 夜`);
  }
  assert.equal(getNightRequiredCount('unknown', 2), 0);
});

test('登记表：角色信息与 ROLES / ROLE_GROUPS 一致，房间剧本缺省为暗流涌动', () => {
  for (const [team, keys] of Object.entries(ROLE_GROUPS)) {
    for (const k of keys) {
      const [name, teamName, ability, icon, align] = ROLES[k];
      assert.deepEqual(
        { key: k, edition: 'tb', team, name, teamName, ability, icon, align },
        (({ night, ...rest }) => rest)(roleDef(k))
      );
      assert.equal(roleTeam(k), team);
      assert.equal(roleAlign(k), align);
      assert.equal(roleName(k), name);
    }
  }
  assert.equal(roleDef('nobody'), null);
  assert.equal(roleName('nobody'), '未知');
  assert.equal(editionOf({}).id, 'tb');
  assert.equal(editionOf({ edition: 'unknown' }).id, 'tb');
  assert.equal(scriptRoles({}), ROLES);
  assert.equal(scriptGroups({}), ROLE_GROUPS);
});

test('登记表：暗流涌动的证据种类都已登记（"没有外来者"与任何世界相容，不登记）', async () => {
  const { infoEvidence, publicEvidence } = await import('../rules/registry.mjs');
  for (const k of ['pair_tf', 'pair_out', 'pair_min', 'chef', 'empath', 'ft', 'reveal']) assert.equal(typeof infoEvidence(k)?.holds, 'function', k);
  assert.equal(infoEvidence('no_out'), null);
  assert.equal(infoEvidence('ft').timed, true);
  for (const k of ['nightdeath', 'slayer_miss', 'virgin']) assert.equal(typeof publicEvidence(k), 'function', k);
  assert.equal(publicEvidence('unknown'), null);
});