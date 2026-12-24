// Simulation engine tests: presets, Contract Net, failures, experiments and recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../src/sim/engine.js';
import { agentDefs, ROLE_SPECS } from '../src/sim/config.js';
import { runTrial, summarize } from '../src/sim/experiments.js';

function stepUntil(sim, t, dt = 0.1) {
  let guard = 0;
  while (sim.t < t && !sim.finished && guard++ < 5000) sim.step(dt);
}

test('agent presets 6/8/10/12 give the required rosters', () => {
  for (const pop of [6, 8, 10, 12]) {
    const sim = new Simulation({ population: pop, load: 'normal', seed: 101 });
    assert.equal(sim.agents.length, pop, `population ${pop}`);
    const expected = Object.fromEntries(agentDefs(pop));
    for (const role of ['coordinator', 'firefighter', 'rescue', 'medical']) {
      const count = sim.agents.filter((a) => a.role === role).length;
      assert.equal(count, expected[role] ?? 0, `${pop} agents role ${role}`);
    }
    assert.equal(new Set(sim.agents.map((a) => a.id)).size, pop, 'unique ids');
    for (const a of sim.agents) assert.ok(a.name && ROLE_SPECS[a.role], 'agent has name and role spec');
  }
});

test('multiple emergencies are allocated through a real Contract Net with delayed messages', () => {
  const sim = new Simulation({ population: 8, load: 'normal', seed: 101 });
  stepUntil(sim, 20);
  assert.ok(sim.incidents.length >= 2, 'several simultaneous emergencies exist');
  const types = new Set(sim.messages.map((m) => m.type));
  for (const type of ['incident.new', 'cfp', 'proposal', 'award']) assert.ok(types.has(type), `message type ${type}`);
  const control = sim.messages.filter((m) => m.type !== 'status');
  assert.ok(control.length > 0);
  assert.ok(control.every((m) => typeof m.text === 'string' && m.text.length > 5), 'human-readable message text');
  assert.ok(control.some((m) => typeof m.delay === 'number' && m.delay > 0), 'transmission delay is applied');
  assert.ok(sim.messages.some((m) => m.status === 'delivered'), 'messages are delivered');
  const assigned = sim.incidents.filter((i) => i.assignedTo != null);
  assert.ok(assigned.length >= 1, 'at least one incident is assigned to an agent');
  // Every award assigns a field agent of the matching capability.
  for (const inc of assigned) {
    for (const unitId of inc.units) {
      const agent = sim.agentById(unitId);
      assert.ok(agent, 'unit exists');
      assert.equal(ROLE_SPECS[agent.role].capability, inc.type, 'role matches incident type');
    }
  }
});

test('failure is detected by heartbeat timeout, task is reassigned, and recovery restores the agent', () => {
  const sim = new Simulation({ population: 8, load: 'normal', seed: 101 });
  // Advance until some field agent has an active task.
  let victim = null;
  for (let i = 0; i < 300 && !victim; i++) {
    sim.step(0.1);
    victim = sim.agents.find((a) => a.role !== 'coordinator' && a.taskId && !a.failed && !a.silent);
  }
  assert.ok(victim, 'a field agent has a task');
  const taskId = victim.taskId;
  const before = sim.stats.failuresDetected;
  assert.equal(sim.injectFailure(victim.id), true);
  assert.equal(victim.silent, true, 'agent stops responding immediately');
  // Advance past heartbeat timeout so the coordinator detects the failure.
  stepUntil(sim, sim.t + 4);
  assert.ok(sim.stats.failuresDetected > before, 'failure detected after heartbeat timeout');
  assert.ok(sim.log.some((l) => l.kind === 'failure' && /detected/i.test(l.text)), 'failure logged');
  assert.ok(sim.stats.tasksReassigned >= 1, 'unfinished task returned for reassignment');
  assert.ok(sim.log.some((l) => /Reassigning|replacement|Re-planning/i.test(l.text)), 'reassignment logged');
  assert.equal(victim.taskId, null, 'failed agent no longer owns the task');
  // Manual recovery control restores the agent.
  sim.repairAgent(victim);
  assert.equal(victim.failed, false);
  assert.equal(victim.silent, false);
  assert.equal(victim.phase, 'RECOVERING');
  assert.ok(sim.stats.recoveries >= 1, 'recovery counted');
  assert.ok(sim.log.some((l) => l.kind === 'recovery' && /repaired/i.test(l.text)), 'recovery logged');
  stepUntil(sim, sim.t + 2.5);
  assert.ok(['IDLE', 'PLANNING', 'OBSERVING', 'NEGOTIATING'].includes(victim.phase) || victim.taskId, 'agent returns to service');
  void taskId;
});

test('utility conflict is detected, declined and logged when an agent receives competing proposals', () => {
  const sim = new Simulation({ population: 12, load: 'high', seed: 101 });
  stepUntil(sim, 30);
  assert.ok(sim.incidents.length >= 3, 'several emergencies compete for units');
  assert.ok(sim.stats.conflictsResolved >= 1, 'a utility conflict was resolved');
  const conflictLogs = sim.log.filter((l) => l.kind === 'conflict');
  assert.ok(conflictLogs.length >= 1, 'conflict event logged');
  assert.match(conflictLogs[0].text, /Declined .*committed to .*utility conflict resolved/);
  const refuses = sim.messages.filter((m) => m.type === 'refuse' && /committed to higher-utility/.test(String(m.content?.reason || '')));
  assert.ok(refuses.length >= 1, 'conflicting incident declined by message');
});

test('fault scenario disables an active firefighter at t = 25 s and recovers it', () => {
  const sim = new Simulation({ population: 8, load: 'normal', fault: { role: 'firefighter', index: 1, at: 25 }, seed: 101 });
  stepUntil(sim, 26);
  assert.ok(sim.stats.faultInjected >= 1, 'fault injected');
  assert.ok(sim.agents.some((a) => a.failed || a.silent), 'an agent is unavailable');
  sim.runHeadless();
  const m = sim.computeMetrics();
  assert.ok(m.failuresDetected >= 1, 'failure detected');
  assert.ok(m.recoveries >= 1, 'agent repaired');
  assert.ok(m.created > 0 && m.completed > 0, 'emergencies resolved');
});

test('manual controls: new emergency and blocked road produce real state changes', () => {
  const sim = new Simulation({ population: 8, load: 'normal', seed: 202 });
  const id = sim.spawnIncident();
  assert.ok(id, 'manual incident id returned');
  stepUntil(sim, 1.0);
  assert.ok(sim.incidents.some((i) => i.id === id), 'incident created after message delivery');
  const edge = sim.blockRandomRoad();
  assert.ok(edge && sim.blocked.size >= 1, 'road is blocked');
  stepUntil(sim, 1.5);
  assert.ok(sim.messages.some((m) => m.type === 'road.blocked'), 'road block published to all units');
  assert.ok(sim.stats.roadsBlocked >= 1);
});

test('12-agent high load scenario runs with all presets and real metrics', () => {
  for (const pop of [6, 10, 12]) {
    const rec = runTrial({ population: pop, load: 'high', seed: 101 });
    assert.equal(rec.metrics.population, pop);
    assert.ok(rec.metrics.created >= 5, `population ${pop} creates emergencies`);
    assert.ok(rec.metrics.completed >= 1, `population ${pop} resolves emergencies`);
    assert.ok(rec.metrics.avgResponseTime >= 0);
    assert.ok(rec.metrics.utilization >= 0 && rec.metrics.utilization <= 100);
    assert.ok(rec.metrics.controlMessages > 0);
    assert.ok(rec.metrics.completionRate >= 0 && rec.metrics.completionRate <= 100);
  }
});

test('experiments are reproducible and summarised over repeated seeds', () => {
  const a = runTrial({ population: 8, load: 'normal', seed: 101 });
  const b = runTrial({ population: 8, load: 'normal', seed: 101 });
  assert.deepEqual(a.metrics, b.metrics, 'same seed gives same metrics');
  const records = [101, 202, 303, 404, 505].map((seed) => runTrial({ population: 8, load: 'normal', seed }));
  const summary = summarize(records);
  assert.equal(summary.runs, 5);
  for (const key of ['completionRate', 'avgResponseTime', 'controlMessages', 'utilization', 'failuresDetected']) {
    assert.equal(typeof summary.mean[key], 'number');
    assert.ok(summary.std[key] >= 0);
  }
  assert.ok(summary.mean.completionRate > 50, 'baseline completes most emergencies');
});
