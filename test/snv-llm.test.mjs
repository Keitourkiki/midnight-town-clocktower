// 梦殒春宵白天私下请求的大模型任务：艺术家自由提问的翻译、博学者的陈述提议、白天回复时刻固定，以及服务端的故障注入。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyAction, applyAdvisorResult, applyLlmTaskResult, llmTasksOf, runTimers, sanitizeRoomForViewer } from '../engine.mjs';
import { roleName, setClock } from '../core.mjs';
import { statementTrue } from '../rules/statements.mjs';
import { abilityUsed } from '../editions/snv/common.mjs';
import { LlmClient, buildDecisionMessages, buildLlmTaskMessages, parseLlmTask } from '../llm.mjs';
import { createAppServer } from '../server.mjs';
import { allCands, cleanup, dawn, dusk, fastForward, lastInfo, ledgerOf, privateOf, snvRoom, tok } from './lib/snv.mjs';

const ART = ['artist', 'savant', 'dreamer', 'nodashii', 'oracle', 'witch', 'mathematician', 'seamstress'];
const NAMES = ['青柠', '海盐', '松果', '鹿角', '月见', '白桃', '雾凇', '琥珀'];
const REFUND = '能力没有消耗';

const modelReply = () => Response.json({ choices: [{ message: { content: 'ok' } }] });

test('大模型队列：满额立即拒绝，排队超时释放位置且不扣次数', async () => {
  let release, calls = 0, charges = 0;
  const hold = new Promise(resolve => { release = resolve; });
  const client = new LlmClient({ maxConcurrent: 1, fetchImpl: async () => {
    calls++;
    await hold;
    return modelReply();
  } });
  const beforeSend = () => charges++;
  const first = client.complete([], { beforeSend });
  const expiring = client.complete([], { beforeSend, timeoutMs: 300 });
  const waiting = Array.from({ length: 31 }, () => client.complete([], { beforeSend }));
  const overflow = client.complete([], { beforeSend });
  const checks = Promise.all([
    assert.rejects(expiring, /排队超时/),
    assert.rejects(overflow, /排队已满/)
  ]);
  const fallback = setTimeout(release, 1200);
  try {
    await checks;
    assert.deepEqual([calls, charges, client.queue.length], [1, 1, 31]);
  } finally {
    clearTimeout(fallback);
    release();
    await Promise.all([first, ...waiting]);
  }
  assert.deepEqual([calls, charges, client.active, client.queue.length], [32, 32, 0, 0]);
});

test('大模型 JSON 降级：普通 400 不重试，格式不支持才重试且每次发送都计费', async () => {
  const formats = [];
  let charges = 0;
  const client = new LlmClient({ fetchImpl: async (_, opts) => {
    formats.push(Boolean(JSON.parse(opts.body).response_format));
    if (formats.length === 1) return new Response('bad content', { status: 400 });
    if (formats.length === 2) return new Response('unsupported response_format', { status: 400 });
    return modelReply();
  } });
  const send = () => client.complete([], { json: true, beforeSend: () => charges++ });
  await assert.rejects(send(), /bad content/);
  assert.equal(client.jsonUnsupported, false);
  assert.equal(await send(), 'ok');
  assert.equal(await send(), 'ok');
  assert.deepEqual(formats, [true, true, false, false]);
  assert.equal(charges, 4);
});

test('大模型 JSON 降级：重试沿用原截止时刻，剩余时间不足不再发送', async t => {
  let at = Date.now(), calls = 0;
  t.mock.method(Date, 'now', () => at);
  const client = new LlmClient({ fetchImpl: async () => {
    calls++;
    at += 900;
    return new Response('unsupported json_object', { status: 400 });
  } });
  await assert.rejects(client.complete([], { json: true, timeoutMs: 1000 }), /超时/);
  assert.equal(calls, 1);
});

/** AI 说书人局、服务端以 decide 模式接入大模型（测试里直接设置房间字段）。 */
function llmRoom(roles = ART, code = 'LLMT') {
  const room = snvRoom(roles, { aiSt: true, code });
  dawn(room, { 2: [1], 5: [1] });
  room.advisor = 'llm';
  room.llmPaused = false;
  return room;
}

test('艺术家截止时刻：迟到的有效翻译和定时器无论谁先执行都只退回一次', () => {
  for (const delta of [0, 1]) for (const timerFirst of [false, true]) {
    try {
      const room = llmRoom();
      applyAction(room, 'day_ability', { ability: 'artist', text: '6号是邪恶的吗？' }, tok(0));
      const [task] = llmTasksOf(room);
      setClock(() => task.deadline + delta);
      if (timerFirst) assert.ok(runTimers(room));
      const result = { statement: { k: 'align_is', seat: 5, align: 'evil' } };
      assert.equal(applyLlmTaskResult(room, { id: task.id, result }), !timerFirst);
      assert.equal(runTimers(room), false);
      assert.equal(abilityUsed(room, 0, 'artist'), false);
      assert.equal(privateOf(room, 0).filter(t => t.includes(REFUND)).length, 1);
      assert.equal(room.seats[0].artistFreeFails, 1);
    } finally {
      cleanup();
    }
  }
});

test('博学者截止时刻：迟到的提议和顾问选择与定时器先执行得到相同结果', () => {
  function answer(timerFirst, delta) {
    try {
      const room = llmRoom();
      applyAction(room, 'day_ability', { ability: 'savant' }, tok(1));
      const [task] = llmTasksOf(room);
      setClock(() => task.deadline + delta);
      if (timerFirst) assert.ok(runTimers(room));
      const statements = [{ k: 'align_is', seat: 5, align: 'evil' }, { k: 'outsider_count', n: 3 }, { k: 'same_align', a: 1, b: 2 }];
      assert.equal(applyLlmTaskResult(room, { id: task.id, result: { statements } }), !timerFirst);
      const p = room.stPending;
      assert.equal(p.awaiting, 'advisor');
      assert.ok(allCands(p).every(c => !/大模型提议/.test(c.tag)));
      const key = p.advisorKeys.find(k => k !== p.recommended);
      assert.ok(key);
      setClock(() => p.readyAt + delta);
      if (timerFirst) assert.ok(runTimers(room));
      assert.equal(applyAdvisorResult(room, { pendingId: p.id, key, model: 'fake' }), !timerFirst);
      assert.equal(runTimers(room), false);
      const log = room.stLog.at(-1);
      assert.deepEqual([log.by, log.followed, log.note, log.advice], ['AI', true, '大模型超时，采用统计推荐', null]);
      return lastInfo(room, 1).ev;
    } finally {
      cleanup();
    }
  }
  for (const delta of [0, 1]) assert.deepEqual(answer(false, delta), answer(true, delta));
});

test('艺术家自由提问：大模型翻译成结构化陈述后按规则求真假；回复时刻仍在 4–8 秒窗口末尾', () => {
  try {
    const room = llmRoom();
    applyAction(room, 'day_ability', { ability: 'artist', text: '6号是邪恶的吗？' }, tok(0));
    const [task] = llmTasksOf(room);
    assert.equal(task.kind, 'artist');
    assert.ok(task.deadline < task.readyAt && task.readyAt - Date.now() <= 8100, '大模型时限早于回复时刻');
    assert.equal(abilityUsed(room, 0, 'artist'), false, '翻译完成前不消耗能力');
    assert.equal(ledgerOf(room, 'visit').length, 0);
    assert.throws(() => applyAction(room, 'day_ability', { ability: 'artist', text: '再问一次' }, tok(0)), /正在等待/);

    assert.equal(applyLlmTaskResult(room, { id: task.id, result: { statement: { k: 'align_is', seat: 5, align: 'evil' } } }), true);
    assert.equal(llmTasksOf(room).length, 0);
    const p = room.stPending;
    assert.equal(p.awaiting, 'timer');
    assert.equal(p.readyAt, task.readyAt, '回复时刻沿用提问时抽的窗口');
    assert.equal(lastInfo(room, 0), null, '到点之前没有回复');
    fastForward(room);
    const e = lastInfo(room, 0);
    assert.deepEqual([e.ev.k, e.ev.yes, e.truthful], ['artist', true, true], '健康的艺术家得到真答案（女巫是邪恶）');
    assert.ok(privateOf(room, 0).some(t => t.includes('按"6号是邪恶阵营"判断') && t.includes('【是】')));
    assert.throws(() => applyAction(room, 'day_ability', { ability: 'artist', question: { k: 'align_is', seat: 1, align: 'evil' } }, tok(0)), /每局只能用一次/);
  } finally {
    cleanup();
  }
});

test('艺术家自由提问：翻译失败、超时、陈述不合法时不消耗能力；过期结果被忽略', () => {
  try {
    const room = llmRoom();
    const ask = text => {
      applyAction(room, 'day_ability', { ability: 'artist', text }, tok(0));
      return llmTasksOf(room).at(-1);
    };
    const t1 = ask('今晚谁会死？');
    applyLlmTaskResult(room, { id: t1.id, error: '大模型认为这个问题没有等价的结构化陈述' });
    assert.equal(privateOf(room, 0).filter(t => t.includes(REFUND)).length, 1);
    assert.equal(abilityUsed(room, 0, 'artist'), false);

    const t2 = ask('4号是恶魔吗？');
    assert.ok(fastForward(room), '到 deadline 由定时器退回');
    assert.equal(llmTasksOf(room).length, 0);
    assert.equal(room.stPending, null);
    assert.equal(privateOf(room, 0).filter(t => t.includes(REFUND)).length, 2);
    assert.equal(applyLlmTaskResult(room, { id: t2.id, result: { statement: { k: 'demon_among', seats: [3] } } }), false, '迟到的结果不再生效');

    const t3 = ask('42号是涡流吗？');
    applyLlmTaskResult(room, { id: t3.id, result: { statement: { k: 'role_is', seat: 41, role: 'vortox' } } });
    assert.equal(privateOf(room, 0).filter(t => t.includes(REFUND)).length, 3, '引擎再校验一遍：越界座位不接受');
    assert.throws(() => ask('再问一次'), /改用.*结构化提问/);
    assert.equal(llmTasksOf(room).length, 0);
    const free = () => sanitizeRoomForViewer(room, tok(0)).viewer.dayAbilities.find(a => a.key === 'artist').free;
    assert.equal(free(), false);
    room.storyteller = { playerToken: 'st', name: '说书人' };
    assert.equal(free(), 'storyteller', '真人说书人的自由判断不受翻译次数限制');
    room.storyteller = null;

    applyAction(room, 'day_ability', { ability: 'artist', question: { k: 'align_is', seat: 5, align: 'evil' } }, tok(0));
    assert.equal(abilityUsed(room, 0, 'artist'), true, '失败几次之后仍能正常提问');
    assert.throws(() => applyAction(room, 'day_ability', { ability: 'artist', question: { k: 'nope' } }, tok(0)), /每局只能用一次/);
  } finally {
    cleanup();
  }
});

test('结构化提问在服务端校验：越界座位、未知角色直接拒绝，不消耗能力', () => {
  try {
    const room = snvRoom(ART, { aiSt: true, code: 'LLMQ' });
    dawn(room, { 2: [1], 5: [1] });
    assert.throws(() => applyAction(room, 'day_ability', { ability: 'artist', question: { k: 'align_is', seat: 99, align: 'evil' } }, tok(0)), /无法识别/);
    assert.throws(() => applyAction(room, 'day_ability', { ability: 'artist', question: { k: 'role_is', seat: 1, role: 'imp' } }, tok(0)), /无法识别/);
    assert.equal(abilityUsed(room, 0, 'artist'), false);
  } finally {
    cleanup();
  }
});

test('涡流在场：翻译后的问题按规则只能给假答案', () => {
  try {
    const room = llmRoom(['artist', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'mathematician'], 'LLMV');
    applyAction(room, 'day_ability', { ability: 'artist', text: '6号是邪恶的吗？' }, tok(0));
    applyLlmTaskResult(room, { id: llmTasksOf(room)[0].id, result: { statement: { k: 'align_is', seat: 5, align: 'evil' } } });
    fastForward(room);
    const e = lastInfo(room, 0);
    assert.deepEqual([e.ev.yes, e.truthful], [false, false], '真命题在涡流下回答"否"');
  } finally {
    cleanup();
  }
});

test('博学者：大模型提议的陈述校验后并入候选，统计模型打分；顾问的选择保存到回复时刻再发出', () => {
  try {
    const room = llmRoom(['savant', 'clockmaker', 'dreamer', 'vigormortis', 'oracle', 'witch', 'mathematician'], 'LLMS');
    applyAction(room, 'day_ability', { ability: 'savant' }, tok(0));
    const [task] = llmTasksOf(room);
    assert.equal(task.kind, 'savant');
    assert.equal(room.stPending, null, '等大模型提议时还没有挂起的裁定');
    applyLlmTaskResult(room, {
      id: task.id,
      result: { statements: [
        { k: 'align_is', seat: 5, align: 'evil' }, { k: 'role_is', seat: 3, role: 'vigormortis' }, { k: 'same_align', a: 1, b: 2 },
        { k: 'outsider_count', n: 3 }, { k: 'role_is', seat: 99, role: 'witch' }
      ] }
    });
    const p = room.stPending;
    assert.equal(p.awaiting, 'advisor');
    assert.equal(p.readyAt, task.readyAt);
    const cands = allCands(p);
    assert.ok(cands.some(c => /大模型提议/.test(c.tag)), '有大模型提议的组合');
    assert.ok(cands.every(c => c.truthful), '健康的博学者：所有候选都是一真一假');
    assert.ok(!cands.some(c => c.label.includes('100号')), '不合法的陈述被丢弃');

    const key = p.advisorKeys.at(-1);
    applyAdvisorResult(room, { pendingId: p.id, key, reason: '测试', model: 'fake' });
    assert.equal(p.awaiting, 'timer', '早到的顾问选择先保存');
    assert.equal(lastInfo(room, 0), null);
    fastForward(room);
    const e = lastInfo(room, 0);
    assert.deepEqual(e.ev, cands.find(c => c.key === key).evidence);
    assert.equal(room.stLog.at(-1).by, 'AI（大模型）');
  } finally {
    cleanup();
  }
});

test('博学者：大模型失败时只用模板；顾问到回复时刻还没回来就按统计推荐', () => {
  try {
    const room = llmRoom(['savant', 'clockmaker', 'dreamer', 'vigormortis', 'oracle', 'witch', 'mathematician'], 'LLMF');
    applyAction(room, 'day_ability', { ability: 'savant' }, tok(0));
    applyLlmTaskResult(room, { id: llmTasksOf(room)[0].id, error: '大模型没有返回 JSON' });
    const p = room.stPending;
    assert.ok(allCands(p).every(c => !/大模型提议/.test(c.tag)));
    fastForward(room);
    assert.equal(lastInfo(room, 0).ev.k, 'savant');
    const log = room.stLog.at(-1);
    assert.equal(log.by, 'AI');
    assert.match(log.note, /大模型超时/);
  } finally {
    cleanup();
  }
});

test('博学者 + 涡流：大模型提议的组合也只能两条都假', () => {
  try {
    const room = llmRoom(['savant', 'clockmaker', 'dreamer', 'vortox', 'oracle', 'witch', 'sage'], 'LLMX');
    applyAction(room, 'day_ability', { ability: 'savant' }, tok(0));
    applyLlmTaskResult(room, {
      id: llmTasksOf(room)[0].id,
      result: { statements: [{ k: 'align_is', seat: 3, align: 'evil' }, { k: 'align_is', seat: 1, align: 'evil' }, { k: 'outsider_count', n: 3 }, { k: 'role_is', seat: 2, role: 'witch' }] }
    });
    const cands = allCands(room.stPending);
    assert.ok(cands.some(c => /大模型提议/.test(c.tag)));
    assert.ok(cands.every(c => !statementTrue(room, c.evidence.a) && !statementTrue(room, c.evidence.b)));
  } finally {
    cleanup();
  }
});

test('白天结束时还在等大模型的请求退回模板：博学者照常收到信息，艺术家不消耗能力', () => {
  try {
    const room = llmRoom(ART, 'LLMD');
    applyAction(room, 'day_ability', { ability: 'artist', text: '6号是邪恶的吗？' }, tok(0));
    applyAction(room, 'day_ability', { ability: 'savant' }, tok(1));
    assert.equal(llmTasksOf(room).length, 2);
    dusk(room);
    assert.equal(room.phase, 'night');
    assert.equal(llmTasksOf(room).length, 0);
    assert.ok(!room.stPending || room.stPending.stepKey, '白天的请求没有拖进夜里');
    assert.ok(privateOf(room, 0).some(t => t.includes(REFUND)));
    assert.equal(abilityUsed(room, 0, 'artist'), false);
    assert.equal(lastInfo(room, 1).ev.k, 'savant');
  } finally {
    cleanup();
  }
});

test('大模型提示词：托管和 AI 补位前后的昵称都脱敏', () => {
  try {
    const room = llmRoom();
    room.seats[1].name = '张三丰(托管)';
    room.seats[2].name = '张三(AI补位)';
    const text = '张三丰和张三(AI补位)、张三和张三丰(托管)';
    const artist = buildLlmTaskMessages(room, { kind: 'artist', seat: 0, text });
    assert.match(artist[1].content, /2号和3号、3号和2号/);
    const decision = buildDecisionMessages(room, { title: text, candidates: [], advisorKeys: [] });
    assert.doesNotMatch(JSON.stringify(decision), /张三|AI补位|托管/);
  } finally {
    cleanup();
  }
});

test('大模型提示词：昵称换成座位号、不出现任何昵称；回复按剧本校验', () => {
  try {
    const room = llmRoom(ART, 'LLMP');
    room.seats.forEach((s, i) => { s.name = NAMES[i]; });
    const task = { id: 'x', kind: 'artist', seat: 0, text: `${NAMES[5]}是邪恶的吗？`, deadline: Date.now() + 3000, readyAt: Date.now() + 5000 };
    const all = msgs => msgs.map(m => m.content).join('\n');
    const artistPrompt = all(buildLlmTaskMessages(room, task));
    for (const n of NAMES) assert.ok(!artistPrompt.includes(n), `提示词里出现了昵称 ${n}`);
    assert.ok(artistPrompt.includes('6号是邪恶的吗？'));
    assert.ok(!artistPrompt.includes('## 魔典'), '翻译任务不需要魔典');

    assert.deepEqual(parseLlmTask('{"statement":{"k":"align_is","seat":6,"align":"邪恶"}}', room, task).result.statement, { k: 'align_is', seat: 5, align: 'evil' });
    assert.deepEqual(parseLlmTask(`好的：{"statement":{"k":"role_is","seat":4,"role":"${roleName('nodashii')}"}}`, room, task).result.statement, { k: 'role_is', seat: 3, role: 'nodashii' });
    assert.throws(() => parseLlmTask('我觉得是', room, task), /没有返回 JSON/);
    assert.throws(() => parseLlmTask('{"statement":null}', room, task), /没有等价/);
    assert.throws(() => parseLlmTask('{"statement":{"k":"align_is","seat":9,"align":"evil"}}', room, task), /不合法/);
    assert.throws(() => parseLlmTask('{"statement":{"k":"role_is","seat":1,"role":"小恶魔"}}', room, task), /不合法/, '别的剧本的角色不接受');
    assert.throws(() => parseLlmTask('{"statement":{"k":"is_evil","seat":1}}', room, task), /不合法/);

    const savantTask = { id: 'y', kind: 'savant', seat: 1, decision: { candidates: [] }, deadline: 0, readyAt: 0 };
    const savantPrompt = all(buildLlmTaskMessages(room, savantTask));
    for (const n of NAMES) assert.ok(!savantPrompt.includes(n), `提示词里出现了昵称 ${n}`);
    assert.ok(savantPrompt.includes('## 魔典') && savantPrompt.includes('邪恶'));
    const r = parseLlmTask('{"statements":[{"k":"outsider_count","n":1},{"k":"align_is","seat":0,"align":"evil"},{"k":"same_align","a":2,"b":2}]}', room, savantTask);
    assert.deepEqual(r.result.statements, [{ k: 'outsider_count', n: 1 }]);
    assert.throws(() => parseLlmTask('{"statements":[{"k":"same_align","a":3,"b":3}]}', room, savantTask), /都不合法/);

    const pending = { candidates: [{ key: 'a', label: '是' }], more: [], advisorKeys: ['a'], title: `第 1 天 · 1号「${NAMES[0]}」【艺术家】`, desc: '', target: 0.5, pBefore: 0.5, recommended: 'a' };
    const decision = buildDecisionMessages(room, pending, { decide: true });
    assert.match(decision[0].content, /梦殒春宵/);
    assert.match(decision[1].content, /6号 女巫（AI·存活·邪恶|6号 女巫（真人·存活·邪恶/);
    for (const n of NAMES) assert.ok(!all(decision).includes(n));
  } finally {
    cleanup();
  }
});

// ── 服务端：真实的大模型调用循环与故障注入（假的 OpenAI 兼容接口）──

async function fakeLlm() {
  const calls = [];
  const state = { mode: 'ok' };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const b = JSON.parse(body || '{}');
      const system = b.messages?.find(m => m.role === 'system')?.content || '';
      const user = b.messages?.find(m => m.role === 'user')?.content || '';
      const kind = system.includes('艺术家私下问了') ? 'artist' : system.includes('博学者今天来拜访你') ? 'savant' : 'decision';
      calls.push({ kind, mode: state.mode, text: `${system}\n${user}` });
      const reply = content => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      };
      if (state.mode === 'timeout') return setTimeout(() => { try { reply('{}'); } catch {} }, 6000);
      if (state.mode === 'badjson') return reply('我认为答案是肯定的');
      if (kind === 'artist') return reply(JSON.stringify({ statement: state.mode === 'outofrange' ? { k: 'align_is', seat: 42, align: 'evil' } : { k: 'align_is', seat: 6, align: 'evil' } }));
      if (kind === 'savant') return reply(JSON.stringify({ statements: [{ k: 'align_is', seat: 6, align: 'evil' }, { k: 'outsider_count', n: 3 }, { k: 'same_align', a: 2, b: 3 }] }));
      const m = user.match(/key=("(?:[^"\\]|\\.)*")/);
      return reply(JSON.stringify({ key: m ? JSON.parse(m[1]) : null, reason: '测试' }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, calls, state, close: () => { server.closeAllConnections?.(); return new Promise(r => server.close(r)); } };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('服务端每日额度：排队过期不计次，JSON 降级重试受剩余额度限制', async () => {
  for (const dailyLimit of [1, 2, 3]) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-llm-usage-'));
    let app;
    try {
      const room = llmRoom();
      applyAction(room, 'day_ability', { ability: 'artist', text: '6号是邪恶的吗？' }, tok(0));
      const other = structuredClone(room);
      other.code = 'WAIT';
      other.llmTasks[0].id += '-wait';
      other.llmTasks[0].deadline = Date.now() + 600;
      fs.writeFileSync(path.join(dataDir, 'rooms.json'), JSON.stringify({ LLMT: room, WAIT: other }));
      let calls = 0;
      app = await createAppServer({
        port: 0, host: '127.0.0.1', quiet: true, dataDir, cloudBridge: false,
        llm: { enabled: true, mode: 'decide', minHumans: 0, roomCode: '', timeoutMs: 3000, maxConcurrent: 1, dailyLimit },
        fetchImpl: async () => {
          if (++calls === 1) {
            await sleep(700);
            return new Response('unsupported response_format', { status: 400 });
          }
          return modelReply();
        }
      });
      for (let i = 0; i < 100 && [...app.rooms.values()].some(r => llmTasksOf(r).length); i++) await sleep(30);
      for (const r of app.rooms.values()) assert.equal(llmTasksOf(r).length, 0);
      await app.close();
      app = null;
      const usage = JSON.parse(fs.readFileSync(path.join(dataDir, 'llm-usage.json'), 'utf8'));
      assert.equal(calls, Math.min(dailyLimit, 2));
      assert.equal(usage.count, calls);
    } finally {
      cleanup();
      await app?.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
});

test('服务端故障注入：非法 JSON、越界陈述、超时都退回且不消耗能力；成功时按规则作答；预算用尽时退回统计推荐；提示词不含昵称', async () => {
  let room;
  try {
    room = snvRoom(ART, { aiSt: true, code: 'SRVLLM' });
    dawn(room, { 2: [1], 5: [1] });
  } finally {
    cleanup();
  }
  room.seats.forEach((s, i) => { s.name = NAMES[i]; });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-snvllm-'));
  const fresh = { ...room, code: 'FRESH' };
  fs.writeFileSync(path.join(dataDir, 'rooms.json'), JSON.stringify({ [room.code]: room, [fresh.code]: fresh }));
  const llm = await fakeLlm();
  const app = await createAppServer({
    port: 0, host: '127.0.0.1', dataDir, cloudBridge: false, quiet: true, nightMinMs: 0, recordMinHumans: 99,
    llm: { enabled: true, baseUrl: llm.url, apiKey: 'sk-test', model: 'fake-model', mode: 'decide', timeoutMs: 3000, nightBudgetMs: 25000, maxConcurrent: 2, narration: false, summary: false, minHumans: 0, dailyLimit: 5, roomCode: '' }
  });
  const base = `http://127.0.0.1:${app.port}`;
  const act = async (action, payload, seat) => {
    const res = await fetch(`${base}/api/rooms/${room.code}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player-Token': tok(seat) }, body: JSON.stringify({ ...payload, action }) });
    const data = await res.json();
    if (res.status !== 200) throw new Error(`${action}: ${data.error}`);
    return data.room;
  };
  const live = () => app.rooms.get(room.code);
  const waitFor = async (fn, ms = 10000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const v = fn();
      if (v) return v;
      await sleep(60);
    }
    throw new Error('等待超时');
  };
  const refunds = () => privateOf(live(), 0).filter(t => t.includes(REFUND)).length;
  try {
    assert.equal(live().advisor, 'llm');
    const ask = text => act('day_ability', { ability: 'artist', text }, 0);

    llm.state.mode = 'badjson';
    await ask(`${NAMES[5]}是邪恶的吗？`);
    await waitFor(() => refunds() === 1);

    llm.state.mode = 'outofrange';
    await ask(`${NAMES[5]}是邪恶的吗？`);
    await waitFor(() => refunds() === 2);

    llm.state.mode = 'timeout';
    const t0 = Date.now();
    await ask(`${NAMES[5]}是邪恶的吗？`);
    await waitFor(() => refunds() === 3);
    assert.ok(Date.now() - t0 < 5500, '超时在大模型时限内退回');
    assert.equal(abilityUsed(live(), 0, 'artist'), false);

    llm.state.mode = 'ok';
    await assert.rejects(ask('再试一次'), /改用.*结构化提问/);
    assert.equal(llm.calls.length, 3);
    room = fresh; // 另一桌仍能翻译，两个房间共用服务端每日额度。
    const t1 = Date.now();
    await ask(`${NAMES[5]}是邪恶的吗？`);
    await waitFor(() => lastInfo(live(), 0));
    const waited = Date.now() - t1;
    assert.ok(waited >= 3900 && waited < 9000, `回复在 4–8 秒窗口末尾（${waited} ms）`);
    assert.deepEqual([lastInfo(live(), 0).ev.yes, lastInfo(live(), 0).truthful], [true, true]);
    assert.equal(abilityUsed(live(), 0, 'artist'), true);

    // 第 5 次调用（博学者提议）用完每日上限：之后的大模型顾问不可用，按统计推荐在回复时刻作答，不再调用。
    await act('day_ability', { ability: 'savant' }, 1);
    await waitFor(() => lastInfo(live(), 1), 10000);
    assert.equal(llm.calls.length, 5);
    assert.equal(live().advisor, null, '预算用尽后不再由大模型代为裁定');
    const log = live().stLog.at(-1);
    assert.equal(log.by, 'AI');
    assert.match(log.note || '', /大模型/);
    assert.throws(() => applyAction(live(), 'day_ability', { ability: 'artist', text: '再问' }, tok(0)), /每局只能用一次/);

    for (const c of llm.calls) for (const n of NAMES) assert.ok(!c.text.includes(n), `第 ${llm.calls.indexOf(c) + 1} 次调用的提示词里出现了昵称 ${n}`);
    assert.ok(llm.calls.filter(c => c.kind === 'artist').every(c => c.text.includes('6号是邪恶的吗？')));
  } finally {
    await app.close();
    await llm.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
