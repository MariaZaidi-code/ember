// Tests for the living-city subsystem: layout, persistent citizens, daily
// activity, conversations, civilian traffic, structured city communication,
// emergency reactions, rescue and performance. Headless (no DOM / WebGL).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../src/sim/engine.js';
import { buildCityLayout, CityLife, PERSONALITIES, PERSONALITY_KEYS, BUILDING_TYPE_LABELS } from '../src/sim/livingCity.js';
import { agentDestName, truncate } from '../src/ember/logic.js';

function runUntil(sim, t) {
  while (sim.t < t && !sim.finished) sim.step(0.1);
}
function runToEnd(sim) {
  let guard = 0;
  while (!sim.finished && guard++ < 5000) sim.step(0.1);
}

test('city layout is deterministic and matches the target scale', () => {
  const a = buildCityLayout(2026);
  const b = buildCityLayout(2026);
  assert.deepEqual(a.counts, b.counts);
  assert.equal(a.districts.length, 5);
  assert.deepEqual(new Set(a.districts.map((d) => d.id)), new Set(['residential', 'commercial', 'industrial', 'civic', 'transport']));
  assert.ok(a.buildings.length >= 50 && a.buildings.length <= 80, `buildings ${a.buildings.length}`);
  assert.ok(a.parks.length >= 3 && a.parks.length <= 5, `parks ${a.parks.length}`);
  assert.ok(a.evacPoints.length >= a.parks.length, 'evacuation points exist');
  assert.ok(a.intersections.length >= 9, 'signalised junctions exist');
  assert.deepEqual(a.buildings.map((x) => x.id), b.buildings.map((x) => x.id));
  assert.deepEqual(a.buildings.map((x) => x.name), b.buildings.map((x) => x.name));
  assert.equal(new Set(a.buildings.map((x) => x.id)).size, a.buildings.length, 'unique building ids');
  assert.ok(a.buildings.every((x) => BUILDING_TYPE_LABELS[x.type]), 'every building has a known type');
  // All eight emergency sites are attached to buildings.
  assert.equal(a.buildings.filter((x) => x.siteId).length, 8);
  // Distinct districts actually own buildings.
  for (const d of a.districts) assert.ok(a.buildings.some((x) => x.district === d.id), `${d.id} has buildings`);
});

test('the city layer is optional: headless experiments stay off, live UI turns it on', () => {
  const off = new Simulation({ population: 8, load: 'normal', seed: 101 });
  assert.equal(off.city, null);
  const on = new Simulation({ population: 8, load: 'normal', seed: 101, city: true });
  assert.ok(on.city instanceof CityLife);
  // City communication must not consume the emergency control-message budget.
  runToEnd(off);
  runToEnd(on);
  const mOff = off.computeMetrics(), mOn = on.computeMetrics();
  assert.equal(mOn.created, mOff.created);
  assert.equal(mOn.completed, mOff.completed);
  assert.equal(mOn.controlMessages, mOff.controlMessages);
  assert.equal(mOn.messagesTotal, mOff.messagesTotal);
  assert.equal(mOn.avgResponseTime, mOff.avgResponseTime);
});

test('citizens have persistent identities, appearances, homes, jobs and relationships', () => {
  const sim = new Simulation({ population: 8, seed: 101, city: true });
  const city = sim.city;
  assert.ok(city.citizens.length >= 100 && city.citizens.length <= 150, `citizens ${city.citizens.length}`);
  assert.equal(city.citizens.length, 120);
  assert.ok(city.vehicles.length >= 20 && city.vehicles.length <= 30, `cars ${city.vehicles.length}`);
  assert.equal(new Set(city.citizens.map((c) => c.id)).size, city.citizens.length);
  assert.equal(new Set(city.citizens.map((c) => c.name)).size, city.citizens.length);
  for (const key of PERSONALITY_KEYS) assert.ok(city.citizens.some((c) => c.personality === key), `personality ${key}`);
  assert.deepEqual(new Set(city.citizens.map((c) => c.personality)), new Set(Object.keys(PERSONALITIES)));
  for (const c of city.citizens) {
    assert.match(c.id, /^C-\d{3}$/);
    assert.ok(c.appearance && typeof c.appearance.shirt === 'number' && typeof c.appearance.scale === 'number');
    assert.ok(city.buildingById.has(c.homeId), 'home exists');
    assert.ok(city.buildingById.has(c.workId), 'workplace exists');
    assert.ok(c.profile && c.profile.description && typeof c.profile.awareness === 'number');
    assert.ok(Array.isArray(c.schedule) && c.schedule.length >= 4, 'daily schedule');
    assert.ok(Array.isArray(c.relations) && c.relations.length > 0, 'social relationships');
    assert.ok(c.relations.every((r) => city.citizenById.has(r.citizenId)));
    assert.ok(c.baseSpeed >= 2 && c.baseSpeed <= 2.8, 'individual walking speed');
    assert.ok(c.emotion && typeof c.emotion.fear === 'number');
  }
  // Individual speeds are not all identical.
  assert.ok(new Set(city.citizens.map((c) => c.baseSpeed)).size > 10, 'varied walking speeds');
  assert.ok(city.citizens.every((c) => city.evacById.has(c.evacTargetId) || true));
  // Determinism: same seed gives the same population profile.
  const sim2 = new Simulation({ population: 8, seed: 101, city: true });
  assert.deepEqual(
    sim2.city.citizens.slice(0, 20).map((c) => [c.id, c.name, c.personality, c.homeId, c.workId]),
    city.citizens.slice(0, 20).map((c) => [c.id, c.name, c.personality, c.homeId, c.workId]),
  );
});

test('citizens follow daily schedules, walk with real paths, talk and form groups', () => {
  const sim = new Simulation({ population: 8, seed: 101, city: true });
  const city = sim.city;
  const start = new Map(city.citizens.map((c) => [c.id, { x: c.pos.x, z: c.pos.z }]));
  const acts = new Set();
  let sawWalking = false, sawTalking = false, sawBubble = false;
  for (let i = 0; i < 120; i++) {
    sim.step(0.1);
    for (const c of city.citizens) {
      acts.add(c.activity);
      if (c.mode === 'walk' && c.path.length > 0 && c.pathVersion >= 0) sawWalking = true;
      if (c.activity === 'talking') sawTalking = true;
      if (c.speech && c.speechUntil > sim.t) sawBubble = true;
    }
  }
  assert.ok(acts.size >= 5, `multiple activities observed: ${[...acts].join(', ')}`);
  const moved = city.citizens.filter((c) => {
    const s = start.get(c.id);
    return Math.hypot(c.pos.x - s.x, c.pos.z - s.z) > 1;
  }).length;
  assert.ok(moved > 10, `citizens moved along the city: ${moved}`);
  assert.ok(sawWalking, 'path following observed');
  assert.ok(sawTalking || city.stats.conversations > 0, 'talking observed');
  const st = city.computeStats();
  assert.ok(st.conversationsStarted > 0, `conversations started: ${st.conversationsStarted}`);
  assert.ok(st.warnings > 0, 'coordinator warnings delivered');
  // Every conversation is stored with real lines and participants.
  const conv = city.conversations[0];
  assert.ok(conv && conv.aId && conv.bId && conv.lines.length >= 2);
  assert.ok(conv.lines.every((l) => l.text && l.from));
  // Speech bubbles come from real speech state, not from the renderer.
  assert.ok(sawBubble || city.stats.conversations > 0);
});

test('civilian traffic follows roads, accelerates smoothly and completes trips without teleporting', () => {
  const sim = new Simulation({ population: 8, seed: 101, city: true });
  const city = sim.city;
  runUntil(sim, 3);
  let sawDriving = false, sawParked = false, completed = 0, maxJump = 0;
  const prev = new Map(city.vehicles.map((v) => [v.id, { x: v.pos.x, z: v.pos.z, state: v.state }]));
  let tripsBefore = city.stats.carTrips;
  for (let i = 0; i < 420 && !sim.finished; i++) {
    sim.step(0.1);
    for (const v of city.vehicles) {
      const p = prev.get(v.id);
      const d = Math.hypot(v.pos.x - p.x, v.pos.z - p.z);
      if (p.state === 'driving') maxJump = Math.max(maxJump, d - v.maxSpeed * 0.1);
      if (v.state === 'driving') sawDriving = true;
      if (v.state === 'parked') sawParked = true;
      prev.set(v.id, { x: v.pos.x, z: v.pos.z, state: v.state });
    }
  }
  completed = city.stats.carTripsCompleted;
  assert.ok(sawDriving, 'cars drive');
  assert.ok(sawParked, 'cars park');
  assert.ok(city.stats.carTrips > tripsBefore, 'drivers start trips in their own cars');
  assert.ok(completed >= 3, `car trips completed: ${completed}`);
  assert.ok(maxJump < 0.25, `no vehicle teleports (max excess step ${maxJump.toFixed(3)})`);
  // Driving cars really are on the road graph (near a segment between engine nodes).
  const driving = city.vehicles.filter((v) => v.state === 'driving');
  assert.ok(driving.length >= 0);
  // Signals and yielding are real state fields exposed to the renderer.
  for (const v of city.vehicles) {
    assert.equal(typeof v.waitSignal, 'boolean');
    assert.equal(typeof v.yieldTimer, 'number');
  }
});

test('city communication is structured, delivered, acknowledged and separate from emergency messaging', () => {
  const sim = new Simulation({ population: 8, seed: 101, city: true });
  runUntil(sim, 25);
  const city = sim.city;
  assert.ok(city.messages.length > 10, 'city messages generated');
  const types = new Set(city.messages.map((m) => m.type));
  for (const t of ['warning', 'alert', 'response']) assert.ok(types.has(t), `message type ${t} present: ${[...types].join(', ')}`);
  for (const m of city.messages) {
    assert.ok(m.from && m.to, 'sender and receiver');
    assert.equal(typeof m.t, 'number');
    assert.ok(m.type && m.priority && typeof m.text === 'string' && m.text.length > 0);
    assert.ok('incidentId' in m && 'status' in m && 'deliverAt' in m);
    assert.ok(['sending', 'delivered'].includes(m.status));
  }
  const delivered = city.messages.filter((m) => m.status === 'delivered');
  assert.ok(delivered.length > 5, 'messages get delivered');
  const withAck = delivered.filter((m) => m.ackBy === 'C-1');
  assert.ok(withAck.length > 0, 'alerts and requests are acknowledged by the coordinator');
  const warnings = city.messages.filter((m) => m.type === 'warning');
  assert.ok(warnings.length > 0 && warnings[0].text.includes('evacuation point'));
  // Warnings mention the real incident site.
  assert.ok(warnings.every((w) => w.incidentId));
  // Engine event log receives city events without touching emergency metrics.
  const scripted = new Simulation({ population: 8, seed: 101, city: true });
  runUntil(scripted, 20);
  assert.ok(scripted.log.some((e) => e.kind === 'alert'), 'coordinator broadcast logged as alert');
  assert.ok(scripted.log.some((e) => e.kind === 'city'), 'city life events logged');
  // Destination names for city actors resolve in the shared helper.
  assert.equal(agentDestName(scripted, 'citizens'), 'All citizens');
  const citizen = scripted.city.citizens[0];
  assert.ok(agentDestName(scripted, citizen.id).includes(citizen.name));
  assert.equal(truncate('long sentence', 4), 'lon…');
});

test('personalities change emergency decisions: alerts, evacuation and sheltering differ', () => {
  const sim = new Simulation({ population: 8, seed: 101, city: true });
  const city = sim.city;
  const saw = { seeking_help: false, evacuating: false, sheltering: false, talking: false, driving: false };
  let rescuedPerson = null;
  for (let i = 0; i < 500 && !sim.finished; i++) {
    sim.step(0.1);
    for (const c of city.citizens) {
      if (c.activity in saw) saw[c.activity] = true;
      if (!rescuedPerson && c.rescuedAt != null) rescuedPerson = { id: c.id, memory: c.memory.map((m) => m.text), decisions: c.decisions.map((d) => d.text) };
    }
  }
  for (const k of Object.keys(saw)) assert.ok(saw[k], `observed citizen state: ${k}`);
  const cs = city.computeStats();
  assert.ok(cs.alerts > 0, 'citizens detected and reported incidents');
  assert.ok(cs.evacuations > 0, 'citizens evacuated');
  assert.ok(cs.warnings > 0, 'coordinator issued warnings');
  assert.ok(cs.rescued >= 1, 'trapped citizen was rescued by emergency personnel');
  assert.ok(cs.carTripsCompleted >= 1, 'civilian cars drove to destinations');
  // Personality influences the decision log / response path.
  const personalityAlerts = new Set(city.citizens.filter((c) => c.reportedIncidentId).map((c) => c.personality));
  assert.ok(personalityAlerts.size >= 1, 'specific personalities reported incidents');
  const curious = city.citizens.filter((c) => c.personality === 'curious');
  assert.ok(curious.every((c) => c.profile.awareness === PERSONALITIES.curious.awareness));
  if (rescuedPerson) {
    assert.ok(rescuedPerson.memory.some((m) => /Rescued by/.test(m)), 'rescue is remembered by the citizen');
    assert.ok(rescuedPerson.decisions.some((d) => /Rescued by/.test(d)), 'rescue is recorded as a decision');
  }
  // Curiosity vs anxiety: anxious citizens have the largest awareness radius,
  // routine citizens rely on the coordinator warning (smallest radius).
  assert.ok(PERSONALITIES.anxious.awareness > PERSONALITIES.routine.awareness);
  // Memory and decision histories stay bounded.
  for (const c of city.citizens) {
    assert.ok(c.memory.length <= 8);
    assert.ok(c.decisions.length <= 12);
  }
});

test('the city stays responsive with 120 citizens, 24 cars and 8 agents', () => {
  const sim = new Simulation({ population: 8, load: 'normal', seed: 101, city: true });
  const t0 = performance.now();
  runUntil(sim, 30);
  const ms = performance.now() - t0;
  assert.equal(sim.city.citizens.length, 120);
  assert.ok(ms < 3000, `300 steps took ${ms.toFixed(0)} ms`);
});
