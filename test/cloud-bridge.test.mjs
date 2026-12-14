// 跨网云桥：服务端通过 MQTT 接收加密命令、发布签名快照。用一个进程内的迷你 MQTT-over-WebSocket broker 测试，不连公网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server.mjs';
import { setClock } from '../core.mjs';
import { createRoomState, getApparentRole, getNightRequiredCount } from '../engine.mjs';
import {
  MqttRoomBus, sealCommand, openCommand, decodeCloudSnapshotForViewer, cloudTopics, ensureCloudKeys,
  verifyPinnedSnapshot, verifyServerKeys, signCloudPayload, sealCommandForSnapshot, createSnapshotPublisher, createCloudCommandFilter
} from '../cloud.mjs';
import { miniBroker } from '../scripts/lib/mini-broker.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('云命令：有效窗口内满额拒收新编号，过期后恢复容量，不提前淘汰发送方时钟稍快的命令', () => {
  let at = 1000000;
  const accept = createCloudCommandFilter({ now: () => at });
  const first = { cid: 'first', ts: at + 1000 };
  assert.ok(accept(first));
  for (let i = 1; i < 50000; i++) assert.ok(accept({ cid: String(i), ts: at }));
  const next = { cid: 'next', ts: at + 1 };
  assert.equal(accept(next), false);
  at += 120000;
  assert.equal(accept(next), false);
  assert.equal(accept(first), false);
  at++;
  assert.ok(accept(next));
  assert.equal(accept(first), false);
  assert.equal(accept({ cid: 'old', ts: at - 120001 }), false);
  assert.equal(accept({ cid: 'bad' }), false);
});

test('云命令：浏览器刷新后仍去重，清理过期编号时保留其他会话数据', () => {
  const data = new Map([['mt-token', 'test']]);
  const storage = {
    get length() { return data.size; },
    key: i => [...data.keys()][i], getItem: k => data.get(k),
    setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k)
  };
  let at = 1000000;
  const load = () => createCloudCommandFilter({ storage, now: () => at });
  const cmd = { cid: 'test', ts: at };
  assert.ok(load()(cmd));
  assert.equal(load()(cmd), false);
  at += 120001;
  const accept = load();
  assert.deepEqual([...data], [['mt-token', 'test']]);
  assert.ok(accept({ ...cmd, ts: at }));
  storage.setItem = () => { throw new Error('存储已满'); };
  const other = { cid: 'other', ts: at };
  assert.ok(accept(other));
  assert.equal(accept(other), false);
});

test('云发布器：入夜与天亮各自完整，连续广播合并为首帧和最新帧', async () => {
  const room = createRoomState({ code: 'DAWN', hostToken: 'p_snapshot_host', hostName: '房主' });
  await ensureCloudKeys(room);
  const frames = [];
  const bus = { publish: (topic, snap, retain) => frames.push({ topic, snap, retain }) };
  const topics = cloudTopics('testframes');
  const { publish } = createSnapshotPublisher(() => bus, topics.state);
  room.phase = 'night';
  room.night = { aliveAtStart: room.seats.map(() => true) };
  const done = publish(room);
  room.seats[1].alive = false;
  publish(room);
  room.night = null;
  room.phase = 'day';
  publish(room);
  room.seats[1].alive = true; // 后续修改也不能影响排队中的天亮帧。
  await done;
  assert.deepEqual(frames.map(({ snap }) => [snap.phase, snap.resolving, snap.seats[1].alive]), [
    ['night', true, true], ['day', false, false]
  ]);
  const pin = await verifyPinnedSnapshot(frames[0].snap);
  assert.ok(pin);
  for (const { topic, snap, retain } of frames) {
    assert.equal(topic, topics.state(room.code));
    assert.equal(retain, true);
    assert.equal(await verifyPinnedSnapshot(snap, pin), pin);
  }
});

test('云发布器：回收后丢弃在途帧和待发帧，同号新房及其他房间照常发布', async () => {
  const room = createRoomState({ code: 'OLD', hostToken: 'p_snapshot_host', hostName: '房主' });
  await ensureCloudKeys(room);
  const frames = [];
  const bus = { publish: (topic, snap) => frames.push([topic, snap.day]) };
  const { publish, evict } = createSnapshotPublisher(() => bus, code => code);
  room.day = 1;
  const old = publish(room);
  publish(room);
  const other = publish({ ...room, code: 'OTHER' });
  evict(room.code);
  room.day = 2;
  await Promise.all([old, other, publish(room)]);
  assert.deepEqual(frames.sort(), [['OLD', 2], ['OTHER', 1]]);
});

test('云发布器：加密失败不阻塞后续帧，离线时保留帧不重复入队', async t => {
  const room = createRoomState({ code: 'QUEUE', hostToken: 'p_snapshot_host', hostName: '房主' });
  await ensureCloudKeys(room);
  t.mock.method(MqttRoomBus.prototype, 'connectOne', () => {});
  const bus = new MqttRoomBus(null);
  try {
    const { publish } = createSnapshotPublisher(() => bus, code => code);
    publish({ ...room, cloudKeys: {} });
    await publish(room);
    assert.equal(bus.retainedCache.get(room.code).phase, room.phase);
    assert.equal(bus.outbox.length, 0);
    bus.publish('cmd', {});
    assert.equal(bus.outbox.length, 1);
    bus.forgetTopic(room.code);
    assert.ok(!bus.retainedCache.has(room.code) && !bus.retainedTopics.has(room.code));
  } finally {
    bus.close();
  }
});

test('云桥建房：同号只成功一次，剩余名额只能分配给一个房间', { skip: typeof WebSocket === 'undefined' }, async () => {
  const broker = await miniBroker();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-create-'));
  const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, maxRooms: 2, cloudBridge: true, cloudNamespace: 'testcreate', mqttUrls: [broker.url], quiet: true, llm: { enabled: false } });
  try {
    const create = async customCode => (await fetch(`http://127.0.0.1:${app.port}/api/rooms`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customCode, name: '房主' })
    })).status;
    assert.deepEqual((await Promise.all([create('ROOM1'), create('room1')])).sort(), [200, 409]);
    assert.deepEqual((await Promise.all([create('ROOM2'), create('ROOM3')])).sort(), [200, 503]);
    assert.equal(app.rooms.size, 2);
  } finally {
    await app.close();
    await broker.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('房主解锁命令区分房间号和解锁码，HTTP 失败时不切换通道', async () => {
  const src = fs.readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const load = new Function('api', 'publish', `
    const serverOn = true, TOKEN = 'test-host', PROFILE_ID = 'test-profile', myName = () => '房主';
    const getBus = () => ({ publish }), TOPICS = { cmd: code => code };
    const waitSnap = () => ({ hostKeys: { ecdh: {} } }), getPin = () => '', setPin = () => {};
    const sealCommandForSnapshot = (snap, pin, packet) => ({ packet });
    const loadLocal = () => null, trustedSnaps = new Map();
    ${src.slice(src.indexOf('async function cloudCmd('), src.indexOf('async function checkServer('))}
    ${src.slice(src.indexOf('async function act('), src.indexOf('async function fetchRoom('))}
    return { cloudCmd, act };
  `);
  const sent = [];
  const { cloudCmd, act } = load(() => ({ res: { status: 404 }, data: { error: '房间不存在' } }),
    (topic, cmd) => sent.push([topic, cmd.code, cmd.unlockCode]));
  const payload = { code: 'test-unlock-code' };
  await cloudCmd('ONE', 'llm_unlock', payload);
  assert.deepEqual(sent, [['ONE', 'ONE', payload.code]]);
  await assert.rejects(act('ONE', 'llm_unlock', payload), /房间不存在/);
  assert.equal(sent.length, 1);
});

test('云桥解锁按房间和房主令牌分别累计，其他房主仍可解锁', { skip: typeof WebSocket === 'undefined' }, async t => {
  // 直接等待订阅回调完成，不连接外部服务，也不依赖消息到达时间。
  const handlers = new Map(), topics = cloudTopics('testunlock');
  t.mock.method(MqttRoomBus.prototype, 'connectOne', () => {});
  t.mock.method(MqttRoomBus.prototype, 'subscribe', (topic, fn) => {
    handlers.set(topic, fn);
    return () => handlers.delete(topic);
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-unlock-'));
  const roomCode = 'test-unlock-code';
  const host = 'p_cloud_host_alpha', other = 'p_cloud_host_beta';
  const rooms = [['ONE', host], ['TWO', host], ['THREE', other]].map(([code, hostToken]) =>
    createRoomState({ code, hostToken, hostName: '房主' }));
  fs.writeFileSync(path.join(dataDir, 'rooms.json'), JSON.stringify(rooms));
  const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, cloudBridge: true, cloudNamespace: 'testunlock', quiet: true, llm: { enabled: false, roomCode } });
  try {
    const unlock = async (code, unlockCode) => {
      const room = app.rooms.get(code);
      const cmd = { action: 'llm_unlock', code, unlockCode, playerToken: room.hostToken };
      await handlers.get(topics.cmd(code))(await sealCommand(room.cloudKeys.ecdh.pub, cmd));
      return Boolean(room.llmUnlocked);
    };
    for (let i = 0; i < 5; i++) assert.equal(await unlock('ONE', 'incorrect'), false);
    assert.equal(await unlock('THREE', roomCode), true, '独立房间的其他房主可正常解锁');
    assert.equal(await unlock('TWO', roomCode), false, '同一令牌跨房间累计');
    app.rooms.get('ONE').hostToken = other;
    assert.equal(await unlock('ONE', roomCode), false, '更换房主后仍保留房间计数');
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

const pubOnly = jwk => ({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
const waitFor = async (fn, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error('等待超时');
};

test('云桥回收：过期即退订，重连只恢复活跃房间，同号可重新建房', { skip: typeof WebSocket === 'undefined' }, async () => {
  const broker = await miniBroker();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-expire-'));
  const expired = createRoomState({ code: 'EXPIRED', hostName: '旧房主', hostToken: 'p_expired_host' });
  expired.updatedAt = Date.now() - 25 * 3600e3;
  fs.writeFileSync(path.join(dataDir, 'rooms.json'), JSON.stringify({ EXPIRED: expired }));
  const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, cloudBridge: true, cloudNamespace: 'testexpire', mqttUrls: [broker.url], quiet: true, llm: { enabled: false } });
  const topics = cloudTopics('testexpire');
  const create = async customCode => {
    const res = await fetch(`http://127.0.0.1:${app.port}/api/rooms`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customCode })
    });
    assert.equal(res.status, 200);
    await res.json();
  };
  const online = code => broker.hasSubscription(topics.cmd(code)) && broker.hasRetained(topics.state(code));
  try {
    assert.ok(!app.rooms.has('EXPIRED'), '启动时不恢复过期房间');
    await create('OLD');
    await waitFor(() => online('OLD'));
    const health = await (await fetch(`http://127.0.0.1:${app.port}/health`)).json();
    assert.deepEqual([health.cloudBridge, health.cloudConnected], [true, true]);
    assert.ok(!broker.hasSubscription(topics.cmd('EXPIRED')) && !broker.hasRetained(topics.state('EXPIRED')));
    const now = Date.now() + 25 * 3600e3;
    setClock(() => now);
    await create('LIVE');
    await waitFor(() => !app.rooms.has('OLD'));
    await waitFor(() => !broker.hasSubscription(topics.cmd('OLD')), 2000);
    broker.restart();
    await waitFor(() => online('LIVE'), 9000);
    assert.ok(!broker.hasSubscription(topics.cmd('OLD')));
    assert.ok(!broker.hasRetained(topics.state('OLD')));
    await create('OLD');
    await waitFor(() => online('OLD'));
  } finally {
    setClock(null);
    await app.close();
    await broker.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('云桥：客座在首夜尚未行动时离房，AI 接管该座并推进到白天', { skip: typeof WebSocket === 'undefined' }, async () => {
  const broker = await miniBroker();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-leave-'));
  const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, cloudBridge: true, cloudNamespace: 'testleave', mqttUrls: [broker.url], quiet: true, llm: { enabled: false } });
  const topics = cloudTopics('testleave');
  const bus = new MqttRoomBus(null, { urls: [broker.url] });
  const code = 'LEAVE1', host = 'p_cloud_host_token1', guest = 'p_cloud_guest_token';
  try {
    bus.subscribe(topics.serverKeys, () => {});
    bus.subscribe(topics.state(code), () => {});
    const keys = await waitFor(() => bus.retainedCache.get(topics.serverKeys));
    bus.publish(topics.lobby, await sealCommand(keys.ecdh, { code, action: 'create', name: '房主', playerToken: host }));
    const snap = await waitFor(() => bus.retainedCache.get(topics.state(code)));
    const send = async (playerToken, action, payload = {}) => {
      bus.publish(topics.cmd(code), await sealCommand(snap.hostKeys.ecdh, { code, playerToken, action, ...payload }));
    };
    const room = app.rooms.get(code);
    await send(guest, 'join', { name: '客座' });
    await waitFor(() => room.seats.some(s => s.playerToken === guest));
    await send(host, 'start');
    await waitFor(() => room.phase === 'night');
    const me = room.seats.find(s => s.playerToken === host);
    const seat = room.seats.findIndex(s => s.playerToken === guest);
    const need = getNightRequiredCount(getApparentRole(me), room.day);
    const targets = room.seats.filter(s => s !== me).slice(0, need).map(s => s.index);
    await send(host, 'night_action', { targets });
    await waitFor(() => me.nightDone);
    assert.equal(room.seats[seat].nightDone, false);
    await send(guest, 'leave');
    await waitFor(() => bus.retainedCache.get(topics.state(code))?.phase === 'day');
    assert.equal(room.seats[seat].occupantType, 'bot');
    assert.equal(room.seats[seat].playerToken, null);
  } finally {
    bus.close();
    await app.close();
    await broker.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('云桥：浏览器用服务端公钥加密建房命令；快照带房主签名；明文与重放的命令被忽略', { skip: typeof WebSocket === 'undefined' && '当前 Node 没有内置 WebSocket' }, async () => {
  const broker = await miniBroker();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cloud-'));
  const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, cloudBridge: true, cloudNamespace: 'testns01', mqttUrls: [broker.url], quiet: true, llm: { enabled: false } });
  const TP = cloudTopics('testns01');
  const bus = new MqttRoomBus(null, { urls: [broker.url] });
  const T1 = 'p_cloud_host_token1';
  const T2 = 'p_cloud_guest_token';
  try {
    bus.subscribe(TP.serverKeys, () => {});
    bus.subscribe(TP.state('CLOUD1'), () => {});
    const keys = await waitFor(() => bus.retainedCache.get(TP.serverKeys)?.ecdh?.x && bus.retainedCache.get(TP.serverKeys));
    assert.ok(!JSON.stringify(keys).includes('"d"'), '公布的只有公钥');

    const create = await sealCommand(keys.ecdh, { code: 'CLOUD1', action: 'create', playerToken: T1, name: '云房主', fillBots: true, seatCount: 7 });
    assert.ok(!JSON.stringify(create).includes(T1), '公共主题上看不到令牌');
    bus.publish(TP.lobby, create);
    const snap1 = await waitFor(() => bus.retainedCache.get(TP.state('CLOUD1')));
    const v1 = await decodeCloudSnapshotForViewer(snap1, T1);
    assert.equal(v1.viewer.isHost, true);
    const pin = v1.hostKeyFp;

    // 明文命令（旧版协议或伪造者）不被执行。
    bus.publish(TP.cmd('CLOUD1'), { code: 'CLOUD1', action: 'chat', playerToken: T1, text: '明文命令' });
    // 加密的入座命令。
    bus.publish(TP.cmd('CLOUD1'), await sealCommand(snap1.hostKeys.ecdh, { code: 'CLOUD1', action: 'join', playerToken: T2, name: '云玩家' }));
    const v2 = await waitFor(async () => {
      const s = bus.retainedCache.get(TP.state('CLOUD1'));
      const v = await decodeCloudSnapshotForViewer(s, T2, pin);
      return v.viewer.seat >= 0 && v;
    });
    assert.ok(v2.viewer.seat >= 0, '加密命令生效：入座成功');

    const chat = await sealCommand(snap1.hostKeys.ecdh, { code: 'CLOUD1', action: 'chat', playerToken: T2, text: '重放测试' });
    bus.publish(TP.cmd('CLOUD1'), chat);
    bus.publish(TP.cmd('CLOUD1'), chat);
    await waitFor(() => app.rooms.get('CLOUD1').logs.some(l => l.text === '重放测试'));
    await sleep(300);
    const logs = app.rooms.get('CLOUD1').logs;
    assert.equal(logs.filter(l => l.text === '重放测试').length, 1, '同一命令只执行一次');
    assert.ok(!logs.some(l => l.text === '明文命令'));

    // 发给 A 房间的命令不能用来操作 B 房间。
    bus.publish(TP.cmd('CLOUD1'), await sealCommand(snap1.hostKeys.ecdh, { code: 'OTHER1', action: 'chat', playerToken: T2, text: '串房间' }));
    await sleep(300);
    assert.ok(!app.rooms.get('CLOUD1').logs.some(l => l.text === '串房间'));
  } finally {
    bus.close();
    await app.close();
    await broker.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('云桥：伪造的高 updatedAt 快照冻结不了房间、骗不走令牌；未签名、被篡改或过期的 server_keys 被拒收', { skip: typeof WebSocket === 'undefined' && '当前 Node 没有内置 WebSocket' }, async () => {
  const broker = await miniBroker();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cloud-'));
  const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, cloudBridge: true, cloudNamespace: 'testns02', mqttUrls: [broker.url], quiet: true, llm: { enabled: false } });
  const TP = cloudTopics('testns02');
  const bus = new MqttRoomBus(null, { urls: [broker.url] }); // 正常客户端
  const evil = new MqttRoomBus(null, { urls: [broker.url] }); // 公共主题上的旁听者 / 伪造者
  const attacker = {};
  await ensureCloudKeys(attacker);
  const evilEcdh = pubOnly(attacker.cloudKeys.ecdh.pub);
  const evilSign = pubOnly(attacker.cloudKeys.sign.pub);
  const T1 = 'p_cloud2_host_tok1';
  const T2 = 'p_cloud2_guest_tok';
  const stolen = [];
  try {
    // ③ 服务端公布的公钥带签名与时间戳。
    bus.subscribe(TP.serverKeys, () => {});
    const keys = await waitFor(() => bus.retainedCache.get(TP.serverKeys)?.sig && bus.retainedCache.get(TP.serverKeys));
    const serverFp = await verifyServerKeys(keys);
    assert.ok(serverFp, '服务端公布的公钥带有效签名');
    assert.equal(await verifyServerKeys(keys, serverFp), serverFp, '与 #s= 固定的指纹一致');
    const { sig: _sig, ...unsignedKeys } = keys;
    assert.equal(await verifyServerKeys(unsignedKeys), '', '未签名的公钥被拒收');
    assert.equal(await verifyServerKeys({ ...keys, ecdh: evilEcdh }), '', '换掉 ECDH 公钥后签名失效');
    const selfSigned = await signCloudPayload(attacker.cloudKeys.sign.priv, { v: 7, ecdh: evilEcdh, sign: evilSign, hostKeys: { sign: evilSign }, at: Date.now() });
    assert.equal(await verifyServerKeys(selfSigned, serverFp), '', '固定指纹后，别人自签名的公钥被拒收');
    assert.equal(await verifyServerKeys(keys, '', keys.at + 300000), '', '超过 5 分钟的公钥被拒收');
    assert.equal(await verifyServerKeys(keys, '', keys.at - 60001), '', '时间戳比本机快 1 分钟以上的公钥被拒收');
    evil.publish(TP.serverKeys, { v: 7, ecdh: evilEcdh, sign: evilSign, at: Date.now() }, true);
    await waitFor(() => bus.retainedCache.get(TP.serverKeys)?.ecdh?.x === evilEcdh.x);
    assert.equal(await verifyServerKeys(bus.retainedCache.get(TP.serverKeys)), '', '公共主题上未签名的公钥公告被拒收');

    bus.subscribe(TP.state('CLOUD2'), () => {});
    bus.publish(TP.lobby, await sealCommand(keys.ecdh, { code: 'CLOUD2', action: 'create', playerToken: T1, name: '云房主', fillBots: true, seatCount: 7 }));
    const snap1 = await waitFor(() => bus.retainedCache.get(TP.state('CLOUD2')));
    const pin = await verifyPinnedSnapshot(snap1);
    assert.ok(pin, '真房主的快照验签通过');
    evil.subscribe(TP.cmd('CLOUD2'), pkt => stolen.push(pkt));

    // 伪造两帧，updatedAt 都是 9e15：一帧沿用真快照、只换上攻击者的 ECDH 公钥（签名随之失效）；一帧用攻击者自己的密钥重新签名。
    const { sig: _sig1, ...body1 } = snap1;
    const tampered = { ...snap1, updatedAt: 9e15, hostKeys: { ...snap1.hostKeys, ecdh: evilEcdh } };
    const forged = await signCloudPayload(attacker.cloudKeys.sign.priv, { ...body1, updatedAt: 9e15, hostKeys: { ecdh: evilEcdh, sign: evilSign } });
    const seen = [];
    bus.subscribe(TP.state('CLOUD2'), s => seen.push(s));
    evil.publish(TP.state('CLOUD2'), tampered, true);
    evil.publish(TP.state('CLOUD2'), forged, true);
    await waitFor(() => seen.filter(s => s.updatedAt === 9e15).length >= 2);
    assert.equal(bus.retainedCache.get(TP.state('CLOUD2')).updatedAt, 9e15, '公共主题上的最后一帧是伪造的');
    assert.equal(await verifyPinnedSnapshot(tampered), '', '换了公钥的快照即使首次见到也验签失败');
    for (const f of [tampered, forged]) {
      assert.equal(await verifyPinnedSnapshot(f, pin), '', '已记下指纹的客户端拒收伪造快照');
      await assert.rejects(sealCommandForSnapshot(f, pin, { code: 'CLOUD2', action: 'join', playerToken: T2 }), /校验失败/, '不会把令牌加密给伪造快照里的公钥');
    }

    // ① 伪造帧之后，真房主的新快照仍照常送达（传输层不再因为 updatedAt 较小而丢弃）。
    bus.publish(TP.cmd('CLOUD2'), (await sealCommandForSnapshot(snap1, pin, { code: 'CLOUD2', action: 'join', playerToken: T2, name: '云玩家' })).packet);
    const v2 = await waitFor(async () => {
      for (const s of seen) {
        if (s.updatedAt === 9e15 || !(await verifyPinnedSnapshot(s, pin))) continue;
        const v = await decodeCloudSnapshotForViewer(s, T2, pin);
        if (v.viewer.seat >= 0) return v;
      }
      return null;
    });
    assert.ok(v2.viewer.seat >= 0, '真房主处理了入座命令，新快照被客户端收到');

    // ② 旁听者收集到的命令包一个也解不开，里面也没有明文令牌。
    bus.publish(TP.cmd('CLOUD2'), (await sealCommandForSnapshot(snap1, pin, { code: 'CLOUD2', action: 'chat', playerToken: T2, text: '你好' })).packet);
    await waitFor(() => stolen.length >= 2);
    for (const p of stolen) assert.equal(await openCommand(attacker.cloudKeys.ecdh.priv, p), null);
    assert.ok(!JSON.stringify(stolen).includes(T2));
  } finally {
    evil.close();
    bus.close();
    await app.close();
    await broker.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
