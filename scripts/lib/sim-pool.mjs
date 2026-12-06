// 自对局的并行执行：按 CPU 核数开 worker，每个 worker 先用固定种子算好开局基线，再按种子逐局跑。
// 每局的结果只取决于它自己的种子（见 simulate.mjs 的 seedGame / warmSetupBaselines），所以并行与串行逐局相同。
import os from 'node:os';
import { Worker } from 'node:worker_threads';

const WORKER = new URL('./sim-worker.mjs', import.meta.url);

/**
 * jobs: [{ players, mode, seed, g, intensity, sim }]，返回与 jobs 同序的结果（由 sim-worker.mjs 的 kind 决定内容）。
 * kind: 'row'（基线报表的一行）| 'features'（校准用的逐日特征）；model：AI 模型版本（见 ai/model.mjs），缺省为 v2。
 */
export async function runPool(jobs, { kind = 'row', model = null, threads = Math.max(1, Math.min(os.cpus().length - 1, 16)), batch = 20, onProgress = null } = {}) {
  const out = new Array(jobs.length);
  let next = 0;
  let done = 0;
  const n = Math.max(1, Math.min(threads, Math.ceil(jobs.length / batch)));
  await Promise.all(Array.from({ length: n }, () => new Promise((resolve, reject) => {
    const w = new Worker(WORKER, { workerData: { kind, model } });
    const feed = () => {
      if (next >= jobs.length) { w.postMessage(null); return; }
      const start = next;
      const slice = jobs.slice(start, start + batch);
      next += slice.length;
      w.postMessage({ start, jobs: slice });
    };
    w.on('message', m => {
      if (m.error) { w.terminate(); reject(new Error(m.error)); return; }
      m.results.forEach((r, k) => { out[m.start + k] = r; });
      done += m.results.length;
      onProgress?.(done, jobs.length);
      feed();
    });
    w.on('error', reject);
    w.on('exit', code => (code === 0 ? resolve() : reject(new Error(`worker 退出码 ${code}`))));
    feed();
  })));
  return out;
}
