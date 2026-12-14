// 进程内的迷你 MQTT-over-WebSocket broker（测试与端到端脚本共用，不连公网）。
import http from 'node:http';
import crypto from 'node:crypto';

/** 只支持本项目用到的子集：CONNECT / SUBSCRIBE / UNSUBSCRIBE / PUBLISH(QoS0, retain) / PINGREQ。 */
export async function miniBroker() {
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
      } else if (type === 10) {
        const topic = body.subarray(4, 4 + body.readUInt16BE(2)).toString();
        subs.get(topic)?.delete(conn);
        wsSend(conn, Buffer.from([0xb0, 2, body[0], body[1]]));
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
    hasSubscription: topic => Boolean(subs.get(topic)?.size),
    hasRetained: topic => retained.has(topic),
    restart() {
      for (const c of conns) c.sock.destroy();
      subs.clear();
      retained.clear();
    },
    close: () => {
      for (const c of conns) c.sock.destroy();
      return new Promise(r => server.close(r));
    }
  };
}
