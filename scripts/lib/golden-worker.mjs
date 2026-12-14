// 黄金对照的 worker：在独立线程里跑分到的场景（模块状态、随机流互不干扰），逐个把结果发回主线程。
import { parentPort, workerData } from 'node:worker_threads';
import { SCENARIOS, runScenario, esmApi, loadBundleApi } from './golden-driver.mjs';
import { BMR_SCENARIOS, runBmrScenario } from './golden-bmr.mjs';
import { SNV_SCENARIOS, runSnvScenario } from './golden-snv.mjs';

const { ids, baselines, mode, html } = workerData;
const api = mode === 'bundle' ? loadBundleApi(html) : esmApi;
const labels = [];
for (const id of ids) {
  const sc = SCENARIOS.find(s => s.id === id) || BMR_SCENARIOS.find(s => s.id === id) || SNV_SCENARIOS.find(s => s.id === id);
  labels.length = 0;
  try {
    const run = await (sc.edition === 'bmr' ? runBmrScenario : sc.edition === 'snv' ? runSnvScenario : runScenario)(sc, {
      api,
      baselines,
      withCloud: mode !== 'bundle',
      onStep: ({ label, ok, err }) => labels.push(`${label.action}${label.token ? ` ${label.token}` : ''} ${ok ? 'ok' : `✗ ${err || ''}`}`.slice(0, 160))
    });
    parentPort.postMessage({ id, run: { ...run, labels: [...labels] } });
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.stack || e) });
  }
}
