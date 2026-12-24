// Batch experiment runner shared by Node (scripts/run-experiments.mjs) and the browser UI.
import { Simulation } from './engine.js';
import { EXPERIMENT_CONFIGS } from './config.js';

export function runTrial({ population, load, fault, seed, keepLog = false, keepMessages = false, maxTime = 190, spawnEnd = 65 }) {
  const sim = new Simulation({ population, load, fault, seed, maxTime, spawnEnd });
  const metrics = sim.runHeadless();
  const record = {
    configKey: null,
    population, load, fault: fault ? { ...fault } : null, seed,
    startedAt: new Date().toISOString(),
    metrics,
    failures: sim.log.filter((l) => l.kind === 'failure' || l.kind === 'recovery').length,
    log: keepLog ? sim.log : undefined,
  };
  if (keepMessages) {
    record.incidents = sim.incidents.map((i) => ({
      id: i.id, type: i.type, site: i.siteName, severity: i.severity, createdAt: i.createdAt,
      assignedAt: i.assignedAt, completedAt: i.completedAt, status: i.status, awardCount: i.awardCount,
      responseTime: i.assignedAt != null ? Math.round((i.assignedAt - i.createdAt) * 10) / 10 : null,
      completionTime: i.completedAt != null ? Math.round((i.completedAt - i.createdAt) * 10) / 10 : null,
    }));
  }
  return record;
}

export function runExperiment(configKey, { reps, keepLog = false, onProgress } = {}) {
  const cfg = EXPERIMENT_CONFIGS[configKey];
  const seeds = cfg.seeds.slice(0, reps ?? cfg.seeds.length);
  const records = seeds.map((seed, idx) => {
    const rec = runTrial({
      population: cfg.population, load: cfg.load, fault: cfg.fault, seed, keepLog,
    });
    rec.configKey = configKey;
    rec.label = cfg.label;
    if (onProgress) onProgress(idx + 1, seeds.length, rec);
    return rec;
  });
  return records;
}

export function summarize(records) {
  const keys = [
    'completionRate', 'avgResponseTime', 'avgCompletionTime', 'controlMessages', 'messagesTotal',
    'utilization', 'failuresDetected', 'recoveries', 'tasksReassigned', 'failedTasks', 'actionFailures',
    'conflictsResolved', 'invalidAssignments', 'replans', 'escalations', 'abandonedTasks', 'created',
    'completed', 'resupplyRequests', 'resupplyDelivered', 'supportRequests', 'waterUsed', 'suppliesUsed',
    'avgCommDelay', 'responseEffectiveness', 'faultInjected',
  ];
  const out = { runs: records.length, mean: {}, std: {}, min: {}, max: {} };
  for (const key of keys) {
    const vals = records.map((r) => r.metrics[key] ?? 0);
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
    out.mean[key] = Math.round(mean * 100) / 100;
    out.std[key] = Math.round(Math.sqrt(variance) * 100) / 100;
    out.min[key] = Math.min(...vals);
    out.max[key] = Math.max(...vals);
  }
  return out;
}
