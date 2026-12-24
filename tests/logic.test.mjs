// Tests for the pure EMBER interface logic (scenarios, history, averages).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCENARIOS, scenarioByKey, scenarioKeyFor, scenarioLabel, runRecord, meanStd,
  historyFor, upsertRecord, truncate, agentDestName, fmt,
} from '../src/ember/logic.js';
import { Simulation } from '../src/sim/engine.js';

test('scenarios cover normal, failure and scalability with 6/8/10/12 agents', () => {
  const experiments = new Set(SCENARIOS.map((s) => s.experiment));
  assert.deepEqual([...experiments].sort(), [1, 2, 3]);
  const pops = new Set(SCENARIOS.filter((s) => s.experiment === 3).map((s) => s.population));
  for (const p of [6, 8, 10, 12]) assert.ok(pops.has(p), `scalability has ${p} agents`);
  assert.ok(scenarioByKey('failure').fault, 'failure scenario injects a fault');
  for (const s of SCENARIOS) assert.equal(s.seeds.length, 5, `${s.key} has 5 repeat seeds`);
});

test('scenario keys map back to the current configuration', () => {
  assert.equal(scenarioKeyFor(8, 'normal', null), 'baseline');
  assert.equal(scenarioKeyFor(8, 'normal', { role: 'firefighter', index: 1, at: 25 }), 'failure');
  assert.equal(scenarioKeyFor(6, 'high', null), 'small6');
  assert.equal(scenarioKeyFor(8, 'high', null), 'highload');
  assert.equal(scenarioKeyFor(10, 'high', null), 'medium10');
  assert.equal(scenarioKeyFor(12, 'high', null), 'large12');
  assert.equal(scenarioKeyFor(12, 'normal', null), 'custom');
  assert.equal(scenarioLabel('baseline'), 'Normal operation');
});

test('mean/std and history averages are computed from real records', () => {
  const rows = [{ metrics: { completionRate: 100, avgResponseTime: 2 } }, { metrics: { completionRate: 80, avgResponseTime: 4 } }];
  const c = meanStd(rows, 'completionRate');
  assert.equal(c.n, 2);
  assert.equal(c.mean, 90);
  assert.equal(c.std, 10);
  const r = meanStd(rows, 'avgResponseTime');
  assert.equal(r.mean, 3);
  assert.equal(r.std, 1);
  assert.equal(meanStd([], 'completionRate').n, 0);
});

test('live runs are stored per config and replaced on replay; experiment trials accumulate', () => {
  let history = [];
  const live = { source: 'live', configKey: 'baseline', seed: 101, metrics: { completionRate: 50 } };
  history = upsertRecord(history, live);
  assert.equal(history.length, 1);
  history = upsertRecord(history, { ...live, metrics: { completionRate: 100 } });
  assert.equal(history.length, 1, 'replayed live seed replaces the old live row');
  assert.equal(history[0].metrics.completionRate, 100);
  history = upsertRecord(history, { source: 'experiment', configKey: 'baseline', seed: 101, metrics: { completionRate: 90 } });
  assert.equal(historyFor(history, 'baseline').length, 2, 'experiment trials are kept separately');
});

test('runRecord reads actual simulation metrics', () => {
  const sim = new Simulation({ population: 8, load: 'normal', seed: 101 });
  sim.runHeadless();
  const rec = runRecord(sim, { source: 'live' });
  assert.equal(rec.configKey, 'baseline');
  assert.equal(rec.population, 8);
  assert.equal(rec.seed, 101);
  assert.ok(rec.metrics.created > 0);
  assert.equal(typeof rec.completionRate, 'number');
  assert.equal(typeof rec.controlMessages, 'number');
});

test('text helpers', () => {
  assert.equal(truncate('abcdefghij', 5), 'abcd…');
  assert.equal(fmt(undefined), '—');
  assert.equal(fmt(2.345, 2), '2.35');
  const sim = new Simulation({ population: 8, seed: 1 });
  assert.equal(agentDestName(sim, 'role:medical'), 'Medical team');
  assert.equal(agentDestName(sim, 'all'), 'All units');
});
