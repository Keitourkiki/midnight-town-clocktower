// 部署配置的一致性：启动前的配置检查、.env.example 与代码读取的环境变量、Docker 镜像包含服务端需要的全部模块。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configFromEnv, createAppServer, validateConfig } from '../server.mjs';
import { MqttRoomBus } from '../cloud.mjs';
import { moduleOrder } from '../scripts/build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('配置检查：默认配置没有错误和警告；非法端口、示例占位口令拒绝启动；可疑设置给出警告', () => {
  const check = env => validateConfig(configFromEnv(env), env);
  assert.deepEqual(check({}), { errors: [], warnings: [] });
  assert.equal(check({ PORT: 'abc' }).errors.length, 1);
  assert.equal(check({ PORT: '70000' }).errors.length, 1);
  assert.equal(check({ ADMIN_PASSWORD: '请换成一串足够长的随机字符' }).errors.length, 1);
  for (const key of ['ADMIN_PASSWORD', 'ADMIN_TOKEN']) {
    assert.match(check({ [key]: '换成32位以上随机串' }).errors.join(), /ADMIN_PASSWORD/);
  }
  assert.deepEqual(check({ ADMIN_PASSWORD: 'x'.repeat(32) }), { errors: [], warnings: [] });
  assert.equal(check({ ADMIN_PASSWORD: 'short' }).warnings.length, 1);
  assert.equal(check({ LLM_MODE: 'auto' }).warnings.length, 1);
  assert.equal(check({ LLM_PROVIDER: 'nope', LLM_API_KEY: 'k' }).warnings.length, 2);
  assert.deepEqual(check({ LLM_PROVIDER: 'deepseek', LLM_API_KEY: 'k', LLM_MODE: 'decide' }), { errors: [], warnings: [] });
});

test('大模型解锁码不足 16 个字符只警告，不显示解锁码原文', () => {
  const check = code => {
    const env = { LLM_ROOM_CODE: code };
    return validateConfig(configFromEnv(env), env);
  };
  const short = 'a'.repeat(15);
  const { errors, warnings } = check(short);
  assert.deepEqual(errors, []);
  assert.match(warnings.join(), /LLM_ROOM_CODE.*16/);
  assert.ok(!warnings.join().includes(short));
  for (const code of ['', 'a'.repeat(16)]) assert.deepEqual(check(code), { errors: [], warnings: [] });
});

test('云桥自检：检查原始命名空间，不清洗非法字符或截断；仅启用时要求 WebSocket', () => {
  const check = ns => {
    const env = { CLOUD_BRIDGE: '1', CLOUD_NAMESPACE: ns };
    return validateConfig(configFromEnv(env), env);
  };
  for (const ns of [undefined, 'abc', 'bad!ns', ' site', 'a'.repeat(33)]) {
    assert.equal(check(ns).warnings.length, 1);
    assert.match(check(ns).warnings[0], /CLOUD_NAMESPACE/);
  }
  for (const ns of ['A_9-', 'my-site', 'a'.repeat(32)]) {
    const { errors, warnings } = check(ns);
    assert.deepEqual(warnings, []);
    if (typeof WebSocket === 'function') assert.deepEqual(errors, []);
    else assert.match(errors.join(), /WebSocket.*Node.*22/);
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  try {
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: undefined });
    assert.match(check('my-site').errors.join(), /WebSocket.*Node.*22/);
    assert.deepEqual(validateConfig(configFromEnv({}), {}), { errors: [], warnings: [] });
  } finally {
    if (original) Object.defineProperty(globalThis, 'WebSocket', original);
    else delete globalThis.WebSocket;
  }
});

test('云桥启动：非法命名空间不创建云桥，健康检查区分未启用与尚未连接', async t => {
  t.mock.method(MqttRoomBus.prototype, 'connectOne', () => {});
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cloud-config-'));
  const opts = { port: 0, host: '127.0.0.1', dataDir, quiet: true, cloudBridge: true, llm: { enabled: false } };
  try {
    await assert.rejects(createAppServer({ ...opts, adminToken: '换成32位以上随机串' }), /ADMIN_PASSWORD/);
    for (const ns of ['abc', 'bad!ns', 'a'.repeat(33), 'valid_ns']) {
      const enabled = ns === 'valid_ns';
      if (enabled && typeof WebSocket !== 'function') {
        await assert.rejects(async () => {
          const app = await createAppServer({ ...opts, cloudNamespace: ns });
          await app.close();
        }, /WebSocket/);
        continue;
      }
      const app = await createAppServer({ ...opts, cloudNamespace: ns });
      try {
        assert.equal(app.config.cloudBridge, enabled);
        for (const route of ['/health', '/api/health']) {
          const health = await (await fetch(`http://127.0.0.1:${app.port}${route}`)).json();
          assert.deepEqual([health.ok, health.cloudBridge, health.cloudConnected], [true, enabled, false]);
        }
      } finally { await app.close(); }
      assert.equal(fs.existsSync(path.join(dataDir, 'cloud-keys.json')), enabled);
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('.env.example 列出了服务端读取的全部环境变量，且不含会被原样启用的占位口令', () => {
  const example = read('.env.example');
  const listed = new Set([...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map(m => m[1]));
  const used = new Set();
  for (const f of ['server.mjs', 'llm.mjs', 'records.mjs', 'cloud.mjs']) {
    for (const m of read(f).matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)) used.add(m[1]);
  }
  used.delete('ADMIN_TOKEN'); // ADMIN_PASSWORD 的旧名，示例里只在注释中提到
  const missing = [...used].filter(k => !listed.has(k));
  assert.deepEqual(missing, [], `.env.example 缺少：${missing.join(', ')}`);
  assert.match(example, /^ADMIN_PASSWORD=$/m);
});

// 从入口出发沿相对 import 收集服务端运行时需要的全部文件。
function importClosure(entry) {
  const seen = new Set();
  const visit = file => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = read(file);
    for (const m of src.matchAll(/^(?:import|export)\s[\s\S]*?from\s*'(\.{1,2}\/[^']+)'/gm)) {
      visit(path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])));
    }
  };
  visit(entry);
  return [...seen];
}

test('Docker 镜像：COPY 列表覆盖 server.mjs 依赖的全部模块，且这些文件没有被 .dockerignore 排除', () => {
  const docker = read('Dockerfile');
  const sources = [];
  for (const m of docker.matchAll(/^COPY\s+(.+)$/gm)) {
    const parts = m[1].trim().split(/\s+/).filter(x => !x.startsWith('--'));
    sources.push(...parts.slice(0, -1).map(s => s.replace(/\/$/, '')));
  }
  const ignored = read('.dockerignore').split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  const isIgnored = f => ignored.some(p => (p.endsWith('/') ? f.startsWith(p) : p.startsWith('*.') ? f.endsWith(p.slice(1)) : f === p));
  assert.ok(!sources.includes('scripts'));
  assert.ok(isIgnored('scripts/e2e.mjs') && isIgnored('.kiro/steering/project-rules.md'));
  // 服务端自己 import 的模块 + 浏览器（服务端模式）按 ES 模块加载的前端依赖
  const need = [...new Set([...importClosure('server.mjs'), ...moduleOrder(), 'dist/index.html', 'dist/style.css'])];
  for (const f of need) {
    assert.ok(sources.some(s => f === s || f.startsWith(s + '/')), `Dockerfile 没有复制 ${f}`);
    assert.ok(!isIgnored(f), `.dockerignore 排除了 ${f}`);
  }
  assert.match(docker, /chown node:node \/data/, '数据卷目录要交给 node 用户，否则首次挂载命名卷后不可写');
});

test('请求体错误按客户端错误返回：JSON 格式错误或不是对象 400、请求体过大 413、不支持的方法 405；端口被占用时 createAppServer 拒绝而不是崩溃', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-config-'));
  const app = await createAppServer({ port: 0, host: '127.0.0.1', dataDir, quiet: true, llm: { enabled: false } });
  try {
    const post = body => fetch(`http://127.0.0.1:${app.port}/api/rooms`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const r1 = await post('{不是 JSON');
    assert.equal(r1.status, 400);
    assert.equal((await r1.json()).error, 'JSON 格式错误');
    const r2 = await post('x'.repeat(70000)).catch(() => null); // 服务端可能在读完前就断开连接
    if (r2) assert.equal(r2.status, 413);
    // "null"、"[]"、"123" 是合法 JSON 但不是对象：按客户端错误返回 400，不再在取字段时抛 TypeError 变成 500。
    const base = `http://127.0.0.1:${app.port}`;
    const code = (await (await post(JSON.stringify({ name: '房主', seatCount: 5 }))).json()).room.code;
    for (const body of ['null', '[]', '123', '"x"']) {
      for (const p of ['/api/rooms', `/api/rooms/${code}`]) {
        const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
        assert.equal(r.status, 400, `${p} ${body}`);
        assert.match((await r.json()).error, /请求体必须是对象/);
      }
    }
    // 房间接口只接受 GET / POST，推送流只接受 GET；其他方法 405（房间不存在时也一样）。
    for (const [method, p] of [['DELETE', '/api/rooms/NOPE'], ['PUT', `/api/rooms/${code}`], ['POST', `/api/rooms/${code}/events`], ['DELETE', `/api/rooms/${code}/events`]]) {
      const r = await fetch(base + p, { method });
      assert.equal(r.status, 405, `${method} ${p}`);
      await r.body?.cancel();
    }
    assert.equal((await fetch(`${base}/api/rooms/NOPE`)).status, 404, 'GET 不存在的房间仍是 404');
    await assert.rejects(
      createAppServer({ port: app.port, host: '127.0.0.1', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mt-config-')), quiet: true, llm: { enabled: false } }),
      e => e.code === 'EADDRINUSE'
    );
  } finally {
    await app.close();
  }
});
