// Headless experiment runner: node scripts/run-experiments.mjs
// Runs 4 configurations x 5 seeds, writes JSON/CSV results and sample logs to results/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPERIMENT_CONFIGS } from '../src/sim/config.js';
import { runTrial, summarize } from '../src/sim/experiments.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'results');
fs.mkdirSync(outDir, { recursive: true });

const all = [];
const summaryRows = [];
const sampleLogs = {};

for (const [key, cfg] of Object.entries(EXPERIMENT_CONFIGS)) {
  const runs = [];
  cfg.seeds.forEach((seed, idx) => {
    const rec = runTrial({ population: cfg.population, load: cfg.load, fault: cfg.fault, seed, keepLog: true, keepMessages: true });
    rec.configKey = key;
    rec.label = cfg.label;
    runs.push(rec);
    all.push({
      configKey: key, label: cfg.label, population: cfg.population, load: cfg.load,
      fault: cfg.fault ? JSON.stringify(cfg.fault) : '', seed, ...rec.metrics,
    });
    if (idx === 0) sampleLogs[key] = { label: cfg.label, seed, metrics: rec.metrics, incidents: rec.incidents, log: rec.log };
    process.stdout.write(`.`);
  });
  const s = summarize(runs);
  summaryRows.push({ key, label: cfg.label, population: cfg.population, load: cfg.load, fault: cfg.fault ? 'yes' : 'no', ...flatten(s) });
  console.log(`\n${cfg.label}\n  completion ${s.mean.completionRate.toFixed(1)}% (sd ${s.std.completionRate.toFixed(1)}) | response ${s.mean.avgResponseTime.toFixed(2)}s | utilization ${s.mean.utilization.toFixed(1)}% | control msgs ${s.mean.controlMessages.toFixed(1)} | failures ${s.mean.failuresDetected.toFixed(1)} | reassigned ${s.mean.tasksReassigned.toFixed(1)}`);
}

function flatten(s) {
  const row = { runs: s.runs };
  for (const k of Object.keys(s.mean)) {
    row[`${k}_mean`] = s.mean[k];
    row[`${k}_std`] = s.std[k];
    row[`${k}_min`] = s.min[k];
    row[`${k}_max`] = s.max[k];
  }
  return row;
}

function toCsv(rows) {
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(',')];
  for (const r of rows) lines.push(headers.map((h) => (typeof r[h] === 'string' && r[h].includes(',') ? `"${r[h]}"` : r[h] ?? '')).join(','));
  return lines.join('\n') + '\n';
}

fs.writeFileSync(path.join(outDir, 'trials.csv'), toCsv(all));
fs.writeFileSync(path.join(outDir, 'summary.csv'), toCsv(summaryRows));
fs.writeFileSync(path.join(outDir, 'experiment-results.json'), JSON.stringify({ generatedAt: new Date().toISOString(), summary: summaryRows, trials: all }, null, 2));
fs.mkdirSync(path.join(outDir, 'logs'), { recursive: true });
for (const [key, data] of Object.entries(sampleLogs)) {
  fs.writeFileSync(path.join(outDir, 'logs', `${key}-sample.json`), JSON.stringify(data, null, 2));
  // Human-readable log sample
  const lines = data.log.map((l) => `[${l.t.toFixed(1).padStart(6)}s] ${l.kind.padEnd(10)} ${l.actor.padEnd(5)} ${l.text}`);
  fs.writeFileSync(path.join(outDir, 'logs', `${key}-sample.log`), lines.join('\n') + '\n');
}
console.log(`\nWrote results to ${outDir}`);
