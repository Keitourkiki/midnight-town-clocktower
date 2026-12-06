// 跨网云桥：服务端通过 MQTT 接收加密命令、发布签名快照。用一个进程内的迷你 MQTT-over-WebSocket broker 测试，不连公网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server.mjs';
import { MqttRoomBus, sealCommand, decodeCloudSnapshotForViewer, cloudTopics } from '../cloud.mjs';
import { miniBroker } from '../scripts/lib/mini-broker.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('云桥：浏览器用服务端公钥加密建房命令；快照带房主签名；明文与重放的命令被忽略', { skip: typeof WebSocket === 'undefined' && '当前 Node 没有内置 WebSocket' }, async () => {
  const broker = await miniBroker();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cloud-'));
  const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, cloudBridge: true, cloudNamespace: 'testns01', mqttUrls: [broker.url], quiet: true, llm: { enabled: false } });
  const TP = cloudTopics('testns01');
  const bus = new MqttRoomBus(null, { urls: [broker.url] });
  const waitFor = async (fn, ms = 6000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const v = await fn();
      if (v) return v;
      await sleep(50);
    }
    throw new Error('等待超时');
  };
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
