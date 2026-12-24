// Pure helpers for the EMBER interface: scenarios, history records, averages.
// No DOM and no Three.js, so they can be tested headless in Node.
import { EXPERIMENT_CONFIGS, SEEDS, ROLE_SPECS } from '../sim/config.js';

// Experiment scenarios shown in the EMBER experiments modal.
// The first five match the recorded batch in results/experiment-results.json;
// `large12` adds the 12-agent high-load case required by the assignment.
export const SCENARIOS = [
  { key: 'baseline', experiment: 1, name: 'Normal operation', label: '8 agents, normal workload', population: 8, load: 'normal', fault: null, seeds: SEEDS },
  { key: 'failure', experiment: 2, name: 'Failure and recovery', label: '8 agents, active firefighter disabled at t = 25 s', population: 8, load: 'normal', fault: { role: 'firefighter', index: 1, at: 25 }, seeds: SEEDS },
  { key: 'small6', experiment: 3, name: 'Scalability · 6 agents', label: '6 agents, high workload (2× emergencies)', population: 6, load: 'high', fault: null, seeds: SEEDS },
  { key: 'highload', experiment: 3, name: 'Scalability · 8 agents', label: '8 agents, high workload (2× emergencies)', population: 8, load: 'high', fault: null, seeds: SEEDS },
  { key: 'medium10', experiment: 3, name: 'Scalability · 10 agents', label: '10 agents, high workload (2× emergencies)', population: 10, load: 'high', fault: null, seeds: SEEDS },
  { key: 'large12', experiment: 3, name: 'Scalability · 12 agents', label: '12 agents, high workload (2× emergencies)', population: 12, load: 'high', fault: null, seeds: SEEDS },
];

export const KEY_METRICS = [
  'completionRate', 'avgResponseTime', 'avgCompletionTime', 'controlMessages', 'messagesTotal',
  'utilization', 'failuresDetected', 'recoveries', 'tasksReassigned', 'conflictsResolved',
  'invalidAssignments', 'avgCommDelay', 'responseEffectiveness', 'waterUsed', 'created', 'completed',
  'escalations', 'supportRequests',
];

export function scenarioByKey(key) {
  return SCENARIOS.find((s) => s.key === key) || null;
}

export function scenarioKeyFor(population, load, fault) {
  const wantsFault = Boolean(fault);
  const found = SCENARIOS.find((s) => s.population === population && s.load === load && Boolean(s.fault) === wantsFault);
  return found ? found.key : 'custom';
}

export function scenarioLabel(key) {
  const s = scenarioByKey(key);
  if (s) return s.name;
  if (key === 'custom') return 'Custom';
  return EXPERIMENT_CONFIGS[key]?.label || key;
}

// Snapshot of the current run, stored in the history table.
export function runRecord(sim, extra = {}) {
  const m = sim.computeMetrics();
  const key = scenarioKeyFor(sim.config.population, sim.config.load, Boolean(sim.config.fault));
  const record = {
    configKey: key, population: sim.config.population, load: sim.config.load, seed: sim.config.seed,
    at: new Date().toISOString(), metrics: m, ...extra,
  };
  for (const k of KEY_METRICS) record[k] = m[k];
  return record;
}

// Mean and population standard deviation of one metric across records.
export function meanStd(records, key) {
  const vals = records.map((r) => r.metrics ? r.metrics[key] : r[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!vals.length) return { n: 0, mean: 0, std: 0, min: 0, max: 0 };
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
  return {
    n: vals.length,
    mean: Math.round(mean * 100) / 100,
    std: Math.round(Math.sqrt(variance) * 100) / 100,
    min: Math.min(...vals),
    max: Math.max(...vals),
  };
}

export function historyFor(history, key) {
  return history.filter((r) => r.configKey === key);
}

// Append records, replacing an earlier live record with the same config + seed.
export function upsertRecord(history, record) {
  const next = history.slice();
  if (record.source === 'live') {
    const idx = next.findIndex((r) => r.source === 'live' && r.configKey === record.configKey && r.seed === record.seed);
    if (idx >= 0) next.splice(idx, 1);
  }
  next.push(record);
  return next;
}

export function roleLabel(role) {
  return ROLE_SPECS[role]?.label || role;
}

export function fmt(v, digits = 1) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return v.toFixed(digits);
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

export function agentDestName(sim, to) {
  if (to === 'all') return 'All units';
  if (to === 'role:firefighter') return 'Firefighter team';
  if (to === 'role:rescue') return 'Rescue team';
  if (to === 'role:medical') return 'Medical team';
  return sim.actorName(to);
}

export function truncate(text, max = 46) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
