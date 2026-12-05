// 跨网云桥：服务端通过 MQTT 接收加密命令、发布签名快照。用一个进程内的迷你 MQTT-over-WebSocket broker 测试，不连公网。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server.mjs';
import { MqttRoomBus, sealCommand, decodeCloudSnapshotForViewer, cloudTopics } from '../cloud.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 只支持本项目用到的子集：CONNECT / SUBSCRIBE / PUBLISH(QoS0, retain) / PINGREQ。 */
async function miniBroker() {
  const subs = new Map();
  const retained = new Map();
  const conns = new Set();
  const encLen = n => {
    const out = [];
    do {
      let b = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) b |= 128;
      out.push(b);
    } while (n > 0);
    return Buffer.from(out);
  };
  const match = (filter, topic) => filter === topic || (filter.endsWith('/+') && topic.startsWith(filter.slice(0, -1)) && !topic.slice(filter.length - 1).includes('/'));
  const wsSend = (conn, payload) => {
    const len = payload.length;
    let head;
    if (len < 126) head = Buffer.from([0x82, len]);
    else if (len < 65536) head = Buffer.from([0x82, 126, len >> 8, len & 255]);
    else {
      head = Buffer.alloc(10);
      head[0] = 0x82;
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(len), 2);
    }
    try { conn.sock.write(Buffer.concat([head, payload])); } catch {}
  };
  const onMqtt = (conn, d) => {
    conn.mq = Buffer.concat([conn.mq, d]);
    while (conn.mq.length >= 2) {
      let mult = 1;
      let rem = 0;
      let pos = 1;
      let b;
      do {
        if (pos >= conn.mq.length) return;
        b = conn.mq[pos++];
        rem += (b & 127) * mult;
        mult *= 128;
      } while (b & 128);
      if (conn.mq.length < pos + rem) return;
      const type = conn.mq[0] >> 4;
      const retain = conn.mq[0] & 1;
      const body = conn.mq.subarray(pos, pos + rem);
      conn.mq = conn.mq.subarray(pos + rem);
      if (type === 1) wsSend(conn, Buffer.from([0x20, 2, 0, 0]));
      else if (type === 8) {
        const id = body.readUInt16BE(0);
        let p = 2;
        let n = 0;
        while (p < body.length) {
          const tl = body.readUInt16BE(p);
          const topic = body.subarray(p + 2, p + 2 + tl).toString();
          p += 3 + tl;
          n++;
          if (!subs.has(topic)) subs.set(topic, new Set());
          subs.get(topic).add(conn);
          for (const [t, pkt] of retained) if (match(topic, t)) wsSend(conn, pkt);
        }
        wsSend(conn, Buffer.from([0x90, 2 + n, id >> 8, id & 255, ...new Array(n).fill(0)]));
      } else if (type === 3) {
        const tl = body.readUInt16BE(0);
        const topic = body.subarray(2, 2 + tl).toString();
        const pkt = Buffer.concat([Buffer.from([0x30]), encLen(body.length), body]);
        if (retain) retained.set(topic, Buffer.concat([Buffer.from([0x31]), encLen(body.length), body]));
        for (const [f, set] of subs) if (match(f, topic)) for (const c of set) wsSend(c, pkt);
      } else if (type === 12) wsSend(conn, Buffer.from([0xd0, 0]));
    }
  };
  const onWs = (conn, d) => {
    conn.buf = Buffer.concat([conn.buf, d]);
    while (conn.buf.length >= 2) {
      const op = conn.buf[0] & 0x0f;
      const masked = conn.buf[1] & 0x80;
      let len = conn.buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (conn.buf.length < 4) return;
        len = conn.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (conn.buf.length < 10) return;
        len = Number(conn.buf.readBigUInt64BE(2));
        off = 10;
      }
      const maskAt = off;
      if (masked) off += 4;
      if (conn.buf.length < off + len) return;
      let payload = Buffer.from(conn.buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= conn.buf[maskAt + (i % 4)];
      conn.buf = conn.buf.subarray(off + len);
      if (op === 8) return conn.sock.end();
      if (op === 0 || op === 1 || op === 2) onMqtt(conn, payload);
    }
  };
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  server.on('upgrade', (req, sock) => {
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, 'Sec-WebSocket-Protocol: mqtt', '', ''].join('\r\n'));
    const conn = { sock, buf: Buffer.alloc(0), mq: Buffer.alloc(0) };
    conns.add(conn);
    sock.on('data', d => onWs(conn, d));
    sock.on('error', () => {});
    sock.on('close', () => {
      conns.delete(conn);
      for (const set of subs.values()) set.delete(conn);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    url: `ws://127.0.0.1:${server.address().port}/mqtt`,
    close: () => {
      for (const c of conns) c.sock.destroy();
      return new Promise(r => server.close(r));
    }
  };
}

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
