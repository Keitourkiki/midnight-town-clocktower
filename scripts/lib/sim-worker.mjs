// sim-pool.mjs 的 worker：逐局跑带种子的自对局，按 kind 返回结果。
import crypto from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { playGameSafe, warmSetupBaselines, seedGame, unseedGame } from '../simulate.mjs';
import { auditLedger } from './oracle-tb.mjs';
import { checkBmrRoom } from './oracle-bmr.mjs';
import { checkSnvRoom } from './oracle-snv.mjs';
import { setModelVariant } from '../../ai/model.mjs';

const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** 基线报表的一行（与 baseline.mjs 原来的串行版本逐字段相同）。 */
export function baselineRow(r, seed, g) {
  if (!r) return { seed, g, stalled: 1 };
  const audit = r.room.edition === 'bmr' ? checkBmrRoom(r.room) : r.room.edition === 'snv' ? checkSnvRoom(r.room) : auditLedger(r.room);
  const st = (r.room.stLog || []).filter(d => d.title !== '开局配板与发身份');
  return {
    seed, g, stalled: 0,
    y: r.goodWin ? 1 : 0,
    days: r.days,
    setupP: r.setupP,
    setup: crypto.createHash('sha256').update((r.room.setupRoles || []).join(',')).digest('hex').slice(0, 8),
    day1: r.forecasts.find(f => f.day === 1)?.p ?? null,
    brier: mean(r.forecasts.map(f => (f.p - (r.goodWin ? 1 : 0)) ** 2)), // 每局等权
    branching: st.filter(d => (d.options || 0) > 1).length,
    checked: audit.checked,
    violations: audit.violations.length,
    ...(r.room.edition === 'bmr' ? { demon: r.room.setupRoles.find(x => ['zombuul', 'pukka', 'shabaloth', 'po'].includes(x)) } : {}),
    ...(r.room.edition === 'snv' ? { demon: (r.room.setupRoles || []).find(x => ['fanggu', 'vigormortis', 'nodashii', 'vortox'].includes(x)) || null } : {})
  };
}

/** 校准用：每局的逐日特征与结局。 */
export function featureRow(r) {
  if (!r) return null;
  return { xs: (r.room.forecasts || []).map(f => f.x).filter(Boolean), y: r.goodWin ? 1 : 0, players: r.room.seats.length, roles: r.room.setupRoles || null };
}

function runJob(job, kind) {
  seedGame(job.gameSeed ?? `${job.seed}:${job.players}:${job.g}`);
  let r;
  try {
    r = playGameSafe({ players: job.players, mode: job.mode, intensity: job.intensity ?? 0.7, agents: job.agents, edition: job.edition || 'tb' });
  } finally {
    unseedGame();
  }
  return kind === 'features' ? featureRow(r) : baselineRow(r, job.seed, job.g);
}

if (parentPort) {
  setModelVariant(workerData.model || 'v2');
  warmSetupBaselines();
  parentPort.on('message', msg => {
    if (!msg) { parentPort.close(); return; }
    try {
      parentPort.postMessage({ start: msg.start, results: msg.jobs.map(j => runJob(j, workerData.kind)) });
    } catch (e) {
      parentPort.postMessage({ error: `${e.message}\n${e.stack}` });
    }
  });
}
