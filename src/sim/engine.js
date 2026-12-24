// Pure simulation engine (no rendering, no DOM) so it can run in the browser or in Node.
//
// Entities: environment (city, roads, hydrants; incidents), 4 emergency roles in one
// multi-agent organisation, a supply truck, a publish-subscribe message bus with latency,
// and a central Contract Net allocator run by the Emergency Coordinator agent.
import { RNG } from './rng.js';
import { CityLife } from './livingCity.js';
import {
  NODES, EDGES, ROAD_NAMES, SITES, FACILITIES, ROLE_SPECS, INCIDENT_SPECS,
  AGENT_LIMITS, LOAD_SPECS, facility, workRequired, resourceRequired, unitsRequired, agentDefs, agentName,
} from './config.js';

const BUSY_STATES = new Set(['en_route', 'working', 'refilling', 'refill_wait', 'restocking', 'waiting_resupply']);
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

const PRIORITY_BY_TYPE = {
  'agent.failed': 3, 'task.failed': 3, 'road.blocked': 3, 'incident.new': 3, 'resupply.request': 2,
  cfp: 2, proposal: 2, award: 2, 'award.accepted': 2, refuse: 2, 'task.complete': 2,
  'support.request': 2, 'resupply.delivered': 2, 'resupply.completed': 1, 'agent.recovered': 1,
};
export function messagePriority(type) {
  return PRIORITY_BY_TYPE[type] ?? 1;
}
export const PRIORITY_NAME = { 3: 'critical', 2: 'high', 1: 'normal' };

export class Simulation {
  constructor(opts = {}) {
    this.config = {
      population: opts.population ?? 8,
      load: opts.load ?? 'normal',
      fault: opts.fault ?? null,
      seed: opts.seed ?? 1,
      spawnEnd: opts.spawnEnd ?? 65,
      maxTime: opts.maxTime ?? 190,
      repairDelay: opts.repairDelay ?? AGENT_LIMITS.repairDelay,
      city: opts.city ?? false,
    };
    this.rng = new RNG(this.config.seed);
    // Separate RNG streams: environment sequence stays comparable across experiments,
    // action outcomes and network delays do not perturb which incidents appear where.
    this.actionRng = new RNG((this.config.seed + 7777) >>> 0);
    this.commRng = new RNG((this.config.seed + 4242) >>> 0);
    this.t = 0;
    this.finished = false;
    this.outcome = null;

    // Road network and blocked roads (environmental challenge)
    this.edges = EDGES.map(([a, b], i) => ({ id: `${a}|${b}`, a, b, name: ROAD_NAMES[i % ROAD_NAMES.length], blocked: false }));
    this.blocked = new Set();
    this.roadVersion = 0;
    this.roadBlockSchedule = [0.2, 18];
    this.roadBlockIdx = 0;

    // Hydrant reserves: water is a limited shared resource that recovers slowly
    this.hydrants = new Map();
    for (const f of FACILITIES) if (f.kind === 'hydrant') this.hydrants.set(f.id, { reserve: AGENT_LIMITS.hydrantReserve });

    // Agents
    this.agents = this.buildAgents();
    this.incidents = [];
    this.incidentCounters = { F: 0, R: 0, M: 0 };
    this.auctions = new Map();
    this.inboxes = new Map();
    for (const a of this.agents) this.inboxes.set(a.id, []);

    // Shared coordination state
    this.resupplyQueue = [];
    this.resupplyReqCounter = 0;
    this.hydrantLocks = new Map();
    this.medDepotBusy = null;
    const depot = facility('LOGISTICS');
    this.supplyTruck = {
      id: 'TRUCK-1', pos: { x: depot.x, z: depot.z }, path: [], target: null, targetAgentId: null,
      routeVersion: -1, state: 'idle', cargo: null, req: null, speed: AGENT_LIMITS.supplyTruckSpeed, heading: 0,
    };

    // Communication + logs / accounting
    this.pending = [];
    this.messages = [];
    this.log = [];
    this.logSeq = 0;
    this.messagesTotal = 0;
    this.controlMessages = 0;
    this.msgSeq = 0;
    this.stats = {
      failuresDetected: 0, tasksReassigned: 0, taskFailures: 0, actionFailures: 0, conflictsResolved: 0,
      invalidAssignments: 0, replans: 0, escalations: 0, noBidAuctions: 0, abandonedTasks: 0, roadsBlocked: 0,
      faultInjected: 0, resupplyRequests: 0, resupplyDelivered: 0, recoveries: 0, supportRequests: 0,
      waterUsed: 0, suppliesUsed: 0, commDelaySum: 0, commDelayCount: 0,
    };
    this.pendingSites = new Set();
    const mult = (LOAD_SPECS[this.config.load] ?? LOAD_SPECS.normal).multiplier;
    const bursts = [{ t: 12, types: ['fire', 'fire'] }, { t: 38, types: ['fire', 'rescue'] }];
    if (mult >= 2) bursts.push({ t: 24, types: ['medical', 'medical'] }, { t: 52, types: ['fire', 'fire'] });
    if (mult >= 3) bursts.push({ t: 30, types: ['fire', 'rescue'] }, { t: 58, types: ['fire', 'medical'] });
    this.burstSchedule = bursts.sort((a, b) => a.t - b.t);
    this.burstIdx = 0;
    this.snapshots = [];
    this.nextSnapshotAt = 2;
    this.nextSpawnAt = 0.8;
    this.faultTriggered = false;
    this.elapsed = 0;

    // Optional living-city layer (citizens, civilian traffic, city messages).
    // Headless experiments leave it off so recorded emergency metrics stay comparable.
    this.city = this.config.city ? new CityLife(this, { seed: this.config.seed }) : null;

    this.logEvent('system', 'ENV', `Simulation created: seed ${this.config.seed}, ${this.config.population} agents, ${this.config.load} workload`);
  }

  // ---------- setup ----------
  buildAgents() {
    const defs = agentDefs(this.config.population);
    const depot = facility('LOGISTICS');
    const station = facility('FIRESTATION');
    const medDepot = facility('MEDDEPOT');
    const cmd = facility('COMMAND');
    const agents = [];
    let slot = 0;
    for (const [role, count] of defs) {
      for (let i = 0; i < count; i++) {
        const spec = ROLE_SPECS[role];
        let x, z;
        if (role === 'coordinator') { x = cmd.x; z = cmd.z; }
        else {
          const base = role === 'firefighter' ? station : role === 'medical' ? medDepot : depot;
          const angle = (slot * 71 * Math.PI) / 180;
          x = Math.min(96, Math.max(4, base.x + Math.cos(angle) * 5));
          z = Math.min(96, Math.max(4, base.z + Math.sin(angle) * 5));
          slot++;
        }
        const id = `${spec.prefix}-${i + 1}`;
        agents.push({
          id, role, index: i, name: agentName(role, i, id), label: spec.label, color: spec.color,
          capability: spec.capability, vehicle: spec.vehicle,
          pos: { x, z }, state: role === 'coordinator' ? 'coordinating' : 'idle', phase: role === 'coordinator' ? 'OBSERVING' : 'IDLE',
          path: [], target: null, targetKind: null, targetId: null, routeVersion: -1,
          taskId: null, attempts: 0, failed: false, silent: false, failedAt: null, recoverAt: null,
          lastSeen: 0, heartbeatTimer: 0, speed: spec.speed,
          water: AGENT_LIMITS.waterMax, supplies: role === 'medical' ? 5 : 0,
          cargo: null, resupplyReqId: null, waitTimer: 0, busyTime: 0,
          hydrantId: null, refillWaitLogged: false, lastDecision: '', lastReason: '', heading: 0,
          proposalsBid: 0, pendingBid: null, decisions: [], phaseUntil: 0, completedUntil: 0, recoverUntil: 0, negotiatingUntil: 0,
        });
      }
    }
    return agents;
  }

  // ---------- logging and messaging ----------
  logEvent(kind, actor, text) {
    this.log.push({ seq: ++this.logSeq, t: round2(this.t), kind, actor, text });
  }

  noteDecision(agent, text) {
    agent.lastDecision = text;
    agent.decisions.push({ t: round2(this.t), text });
    if (agent.decisions.length > 6) agent.decisions.shift();
  }

  actorName(id) {
    if (id === 'ENV') return 'City Environment';
    if (id === 'TRUCK-1') return 'Supply Truck';
    if (id === 'citizens') return 'All citizens';
    if (this.city) {
      const c = this.city.citizenById.get(id);
      if (c) return `${c.name} (${c.id})`;
      if (this.city.vehicleById.has(id)) return `Vehicle ${id}`;
    }
    const a = this.agentById(id);
    return a ? a.name : id;
  }

  recipientLabel(to) {
    if (to === 'all') return 'All units';
    if (to.startsWith('role:')) {
      const spec = ROLE_SPECS[to.slice(5)];
      return spec ? `${spec.label} team` : to;
    }
    return this.actorName(to);
  }

  commDelay(priority) {
    const base = priority === 3 ? 0.08 : priority === 2 ? 0.12 : 0.2;
    return base + this.commRng.float() * 0.24;
  }

  // Publish a structured message to the broker. Direct (agent id) or broadcast ('all',
  // 'role:<name>'). Non-heartbeat messages experience a realistic transmission delay.
  publish(msg) {
    const priority = msg.priority ?? messagePriority(msg.type);
    const m = {
      id: ++this.msgSeq, t: round2(this.t), from: msg.from, to: msg.to, type: msg.type,
      content: msg.content ?? {}, priority, incidentId: msg.content?.incidentId ?? null, status: 'sending',
    };
    m.text = this.describeMessage(m);
    this.messages.push(m);
    if (this.messages.length > 700) this.messages.shift();
    this.messagesTotal++;
    if (m.type === 'status') {
      m.status = 'delivered';
      this.deliver(m);
      return m;
    }
    this.controlMessages++;
    const delay = this.commDelay(priority);
    m.delay = round2(delay);
    m.deliverAt = round2(this.t + delay);
    this.stats.commDelaySum += delay;
    this.stats.commDelayCount++;
    this.pending.push({ m, at: m.deliverAt });
    this.logEvent('message', m.from, `→ ${this.recipientLabel(m.to)}: ${m.text}`);
    return m;
  }

  deliver(m) {
    m.status = 'delivered';
    for (const r of this.recipientsOf(m.to)) {
      if (r.id === m.from) continue;
      const box = this.inboxes.get(r.id);
      if (box) box.push(m);
    }
  }

  deliverDue() {
    if (!this.pending.length) return;
    const due = [];
    const rest = [];
    for (const p of this.pending) {
      if (p.at <= this.t + 1e-9) due.push(p); else rest.push(p);
    }
    if (!due.length) return;
    this.pending = rest;
    due.sort((a, b) => a.at - b.at || a.m.id - b.m.id);
    for (const p of due) this.deliver(p.m);
  }

  // Turn structured message content into a human sentence (used by feed + logs).
  describeMessage(m) {
    const c = m.content || {};
    const incLabel = (id) => id ?? 'the incident';
    switch (m.type) {
      case 'incident.new': {
        const spec = INCIDENT_SPECS[c.type];
        return `New ${(spec ? spec.label : c.type).toLowerCase()} reported at ${c.site} (${c.id}), severity ${c.severity}${c.note ? ' — ' + c.note : ''}`;
      }
      case 'cfp': {
        const spec = INCIDENT_SPECS[c.type];
        return `${c.support ? 'Request for a support unit on' : 'Task announcement for'} ${incLabel(c.incidentId)}: ${spec ? spec.label.toLowerCase() : c.type} at ${c.site}, priority ${c.priority}${c.support ? ` (${c.units} unit${c.units === 1 ? '' : 's'} already working)` : ''}`;
      }
      case 'proposal':
        return `Bid for ${incLabel(c.incidentId)}: utility ${c.utility}, arrival in ${c.eta} s`;
      case 'award':
        return `Assignment decision: ${incLabel(c.incidentId)} awarded (winning utility ${c.utility})`;
      case 'award.accepted':
        return `Accepted assignment ${incLabel(c.incidentId)}`;
      case 'refuse':
        return `Declined ${incLabel(c.incidentId)}: ${String(c.reason || 'not available').replace(/_/g, ' ')}`;
      case 'task.complete':
        return `Task ${incLabel(c.incidentId)} completed`;
      case 'task.failed':
        return `Task ${incLabel(c.incidentId)} failed: ${c.reason}`;
      case 'resupply.request':
        return `Requested ${c.amount} ${c.resource} for ${incLabel(c.incidentId)}`;
      case 'resupply.delivered':
        return `Delivered ${c.amount} ${c.resource} (request ${c.reqId})`;
      case 'resupply.completed':
        return `Delivery ${c.reqId} completed for ${this.actorName(c.agentId)}`;
      case 'road.blocked':
        return `Road blocked: ${c.road}. Units must recalculate their routes`;
      case 'agent.failed':
        return `Failure notification: ${this.actorName(c.agentId)} stopped responding (${c.reason})`;
      case 'agent.recovered':
        return 'Back in service and ready for new tasks';
      case 'support.request':
        return `Requested ${c.need} support at ${c.site} for ${incLabel(c.incidentId)}`;
      default:
        return m.type;
    }
  }

  recipientsOf(to) {
    if (to === 'all') return this.agents;
    if (to.startsWith('role:')) {
      const role = to.slice(5);
      return this.agents.filter((a) => a.role === role);
    }
    const a = this.agentById(to);
    return a ? [a] : [];
  }

  agentById(id) {
    return this.agents.find((a) => a.id === id);
  }

  // ---------- routing ----------
  nearestNode(pos) {
    let best = null, bestD = Infinity;
    for (const [id, n] of Object.entries(NODES)) {
      const d = Math.hypot(n.x - pos.x, n.z - pos.z);
      if (d < bestD) { bestD = d; best = id; }
    }
    return best;
  }

  nodePath(from, to) {
    if (from === to) return [from];
    const adj = {};
    for (const [id] of Object.entries(NODES)) adj[id] = [];
    for (const e of this.edges) {
      if (this.blocked.has(e.id)) continue;
      adj[e.a].push(e.b);
      adj[e.b].push(e.a);
    }
    const dist = {}, prev = {}, visited = new Set();
    for (const id of Object.keys(NODES)) dist[id] = Infinity;
    dist[from] = 0;
    while (true) {
      let u = null, ud = Infinity;
      for (const id of Object.keys(NODES)) {
        if (!visited.has(id) && dist[id] < ud) { ud = dist[id]; u = id; }
      }
      if (u === null) break;
      if (u === to) break;
      visited.add(u);
      for (const v of adj[u]) {
        const w = Math.hypot(NODES[u].x - NODES[v].x, NODES[u].z - NODES[v].z);
        if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; prev[v] = u; }
      }
    }
    if (dist[to] === Infinity) return null;
    const path = [to];
    let cur = to;
    while (cur !== from) { cur = prev[cur]; path.unshift(cur); }
    return path;
  }

  buildRoute(entity, targetPos) {
    const sn = this.nearestNode(entity.pos);
    const en = this.nearestNode(targetPos);
    const np = this.nodePath(sn, en);
    if (!np) return null;
    const path = [];
    for (let i = 1; i < np.length; i++) path.push({ x: NODES[np[i]].x, z: NODES[np[i]].z });
    path.push({ x: targetPos.x, z: targetPos.z });
    return path;
  }

  // Assign a road route to any moving entity (agent or truck)
  routeEntity(entity, targetPos, state, targetKind, targetId) {
    const path = this.buildRoute(entity, targetPos);
    if (!path) { entity.path = []; return false; }
    entity.path = path;
    entity.target = { x: targetPos.x, z: targetPos.z };
    if (state) entity.state = state;
    if (targetKind !== undefined) entity.targetKind = targetKind;
    if (targetId !== undefined) entity.targetId = targetId;
    entity.routeVersion = this.roadVersion;
    return true;
  }

  setAgentTarget(agent, targetKind, targetId, targetPos, state = 'en_route') {
    const ok = this.routeEntity(agent, targetPos, state, targetKind, targetId);
    if (ok && state === 'en_route' && agent.phase !== 'ASSIGNED') agent.phase = 'MOVING';
    return ok;
  }

  advance(entity, dt) {
    let remaining = entity.speed * dt;
    while (remaining > 0 && entity.path.length) {
      const p = entity.path[0];
      const dx = p.x - entity.pos.x, dz = p.z - entity.pos.z;
      const d = Math.hypot(dx, dz);
      if (d <= remaining) {
        entity.pos.x = p.x; entity.pos.z = p.z;
        entity.path.shift();
        remaining -= d;
      } else {
        entity.pos.x += (dx / d) * remaining;
        entity.pos.z += (dz / d) * remaining;
        entity.heading = Math.atan2(dx, dz);
        remaining = 0;
      }
    }
    return entity.path.length === 0;
  }

  // ---------- main loop ----------
  step(dt = 0.1) {
    if (this.finished) return;
    this.t = round2(this.t + dt);
    this.elapsed += dt;

    this.updateEnvironment();
    this.deliverDue();
    this.updateSupplyTruck(dt);
    for (const a of this.agents) {
      if (a.role === 'coordinator') this.updateCoordinator(a, dt);
      else this.updateFieldAgent(a, dt);
    }
    // hydrant reserves slowly recover
    for (const h of this.hydrants.values()) h.reserve = Math.min(AGENT_LIMITS.hydrantReserve, h.reserve + AGENT_LIMITS.hydrantRecover * dt);
    this.updateIncidents();
    if (this.city) this.city.step(dt);
    this.maybeSnapshot();
    this.checkEnd();
  }

  // ---------- environment ----------
  updateEnvironment() {
    const t = this.t;

    // Road blocks (dynamic challenge)
    while (this.roadBlockIdx < this.roadBlockSchedule.length && t >= this.roadBlockSchedule[this.roadBlockIdx]) {
      this.roadBlockIdx++;
      this.blockRandomRoad();
    }

    this.pendingSites.clear();

    // Fault injection: disable an ACTIVE agent (prefer one that is currently busy)
    if (this.config.fault && !this.faultTriggered && t >= this.config.fault.at) {
      const f = this.config.fault;
      const candidates = this.agents.filter((a) => a.role === f.role && !a.failed && !a.silent);
      const active = candidates.filter((a) => BUSY_STATES.has(a.state));
      const pool = active.length ? active : t >= f.at + 25 ? candidates : [];
      if (pool.length) {
        const victim = pool[f.index % pool.length];
        this.faultTriggered = true;
        this.stats.faultInjected++;
        this.logEvent('env', 'ENV', `${victim.name} (${victim.id}) stops responding during ${victim.taskId ? 'task ' + victim.taskId : victim.state}`);
        this.disableAgent(victim);
      }
    }

    // Scheduled simultaneous emergencies (bursts)
    while (this.burstIdx < this.burstSchedule.length && t >= this.burstSchedule[this.burstIdx].t) {
      const burst = this.burstSchedule[this.burstIdx++];
      this.logEvent('env', 'ENV', `Simultaneous emergencies reported: ${burst.types.map((x) => INCIDENT_SPECS[x].label.toLowerCase()).join(' + ')}`);
      for (const type of burst.types) this.spawnIncident(type);
    }

    // New emergencies
    if (t >= this.nextSpawnAt && t < this.config.spawnEnd) {
      this.spawnIncident();
      const spec = LOAD_SPECS[this.config.load] ?? LOAD_SPECS.normal;
      const interval = Math.min(14, Math.max(1.0, -Math.log(1 - this.rng.float()) * spec.meanInterval + 0.5));
      this.nextSpawnAt = t + interval;
    }
  }

  blockRandomRoad() {
    const candidates = this.edges.filter((e) => !this.blocked.has(e.id));
    if (!candidates.length) return null;
    for (let attempt = 0; attempt < 30; attempt++) {
      const e = this.rng.pick(candidates);
      this.blocked.add(e.id);
      // keep the road network connected
      let ok = true;
      for (const id of Object.keys(NODES)) {
        if (!this.nodePath('n4', id)) { ok = false; break; }
      }
      if (ok) {
        e.blocked = true;
        this.roadVersion++;
        this.stats.roadsBlocked++;
        this.logEvent('env', 'ENV', `Road blocked: ${e.name} (${e.a}–${e.b})`);
        this.publish({ from: 'ENV', to: 'all', type: 'road.blocked', content: { edge: e.id, road: e.name, from: e.a, to: e.b } });
        return e;
      }
      this.blocked.delete(e.id);
      this.roadVersion++;
    }
    return null;
  }

  // UI action: clear a blocked road (only for manual map repair)
  clearRandomRoadBlock() {
    if (!this.blocked.size) return null;
    const id = [...this.blocked][0];
    this.blocked.delete(id);
    const e = this.edges.find((x) => x.id === id);
    if (e) e.blocked = false;
    this.roadVersion++;
    if (e) this.logEvent('env', 'ENV', `${e.name} has been cleared and reopened`);
    return e;
  }

  spawnIncident(typeOverride) {
    const t = this.t;
    const type = typeOverride ?? this.rng.weighted([['fire', 0.42], ['rescue', 0.3], ['medical', 0.28]]);
    const free = SITES.filter((s) => !this.pendingSites.has(s.id) && !this.incidents.some((i) => i.siteId === s.id && i.status !== 'completed'));
    if (!free.length) return null;
    let pool = free.filter((s) => s.type === type);
    pool = pool.length ? pool : free;
    const site = this.rng.pick(pool);
    this.pendingSites.add(site.id);
    const severity = this.rng.weighted([[1, 0.35], [2, 0.4], [3, 0.25]]);
    const spec = INCIDENT_SPECS[type];
    const id = `${spec.prefix}-${++this.incidentCounters[spec.prefix]}`;
    this.publish({
      from: 'ENV', to: 'C-1', type: 'incident.new',
      content: { id, type, site: site.name, severity, priority: severity * 10 },
    });
    return id;
  }

  // ---------- coordinator (Emergency Coordinator agent) ----------
  createIncident(p) {
    const t = this.t;
    const site = SITES.find((s) => s.name === p.site);
    const spec = INCIDENT_SPECS[p.type];
    const sev = clampSeverity(p.severity);
    const cnt = this.incidentCounters[spec.prefix] || 0;
    const incident = {
      id: p.id, type: p.type, siteId: site.id, siteName: p.site, buildingType: site.kind,
      x: site.x + ((cnt % 3) - 1) * 1.3, z: site.z + (((cnt + 1) % 3) - 1) * 1.3,
      createdAt: t, baseSeverity: sev, severity: sev,
      workRequired: workRequired(p.type, sev), workDone: 0,
      priority: sev * 10, status: 'pending', assignedTo: null, assignedAt: null, completedAt: null,
      units: [], needUnits: unitsRequired(p.type, sev), attempts: 0, announceCount: 0, retries: 0,
      nextAnnounceAt: t, nextSupportAt: 0, awardCount: 0, history: [{ t, text: `Reported at ${p.site} (severity ${sev})` }],
    };
    incident.units = [];
    this.incidents.push(incident);
    const specLabel = spec.label;
    this.logEvent('event', 'C-1', `New ${specLabel.toLowerCase()} at ${p.site} [${p.id}], severity ${sev}${p.note ? ' — ' + p.note : ''}`);
    incident.history.push({ t, text: `Coordinator created task ${p.id} (priority ${incident.priority})` });
    return incident;
  }

  updateCoordinator(c, dt) {
    c.busyTime += dt;
    const t = this.t;
    const inbox = this.inboxes.get(c.id);
    const msgs = inbox.splice(0, inbox.length);

    for (const m of msgs) {
      if (m.type === 'incident.new') {
        this.createIncident(m.content);
      } else if (m.type === 'proposal') {
        const auction = this.auctions.get(m.content.incidentId);
        if (auction && auction.notified.includes(m.from)) {
          auction.proposals.push({ agentId: m.from, utility: m.content.utility, eta: m.content.eta });
        } else {
          this.logEvent('guardrail', 'C-1', `Late or invalid bid from ${m.from} for ${m.content.incidentId} ignored`);
        }
      } else if (m.type === 'refuse') {
        const inc = this.incidents.find((i) => i.id === m.content.incidentId);
        if (m.content.reason === 'invalid_award' && inc && inc.status === 'assigned' && inc.units.includes(m.from)) {
          inc.units = inc.units.filter((u) => u !== m.from);
          inc.assignedTo = inc.units[0] ?? null;
          this.stats.invalidAssignments++;
          this.logEvent('guardrail', 'C-1', `Invalid assignment to ${m.from} rejected (${m.content.detail}); resolution recorded`);
          if (!inc.units.length) { inc.status = 'pending'; inc.nextAnnounceAt = t + 0.4; }
          else inc.nextSupportAt = t + 0.4;
        } else {
          this.logEvent('decision', 'C-1', `${this.actorName(m.from)} declined ${m.content.incidentId}: ${String(m.content.reason || '').replace(/_/g, ' ')}`);
        }
      } else if (m.type === 'status') {
        const a = this.agentById(m.from);
        if (a && !a.failed) a.lastSeen = t;
      } else if (m.type === 'task.complete') {
        this.logEvent('task', 'C-1', `${m.content.incidentId} confirmed complete by ${this.actorName(m.from)}; shared situation updated`);
      } else if (m.type === 'task.failed') {
        const inc = this.incidents.find((i) => i.id === m.content.incidentId);
        if (inc && inc.status !== 'completed') {
          inc.units = inc.units.filter((u) => u !== m.from);
          inc.assignedTo = inc.units[0] ?? null;
          inc.retries++;
          this.stats.tasksReassigned++;
          this.stats.taskFailures++;
          if (!inc.units.length) { inc.status = 'pending'; inc.nextAnnounceAt = t + 0.4; }
          else inc.nextSupportAt = 0;
          this.logEvent('task', 'C-1', `Re-planning ${inc.id} after failure report from ${this.actorName(m.from)}: ${m.content.reason}`);
        }
      } else if (m.type === 'resupply.request') {
        const req = {
          id: `RS-${++this.resupplyReqCounter}`, agentId: m.from, resource: m.content.resource,
          amount: m.content.amount, requestedAt: t, status: 'queued', incidentId: m.content.incidentId,
        };
        this.resupplyQueue.push(req);
        this.stats.resupplyRequests++;
        this.logEvent('decision', 'C-1', `Resupply request ${req.id}: ${req.amount} ${req.resource} for ${this.actorName(m.from)}`);
      } else if (m.type === 'resupply.completed') {
        this.logEvent('task', 'C-1', `Delivery ${m.content.reqId} delivered to ${this.actorName(m.content.agentId)}`);
      } else if (m.type === 'agent.recovered') {
        this.logEvent('recovery', 'C-1', `${this.actorName(m.from)} is back online`);
      } else if (m.type === 'support.request') {
        // Cross-role collaboration: rescue team asks the coordinator for medical support
        const site = SITES.find((s) => s.name === m.content.site);
        if (m.content.need === 'medical' && site && !this.incidents.some((i) => i.siteId === site.id && i.status !== 'completed' && i.type === 'medical')) {
          this.stats.supportRequests++;
          const id = `M-${++this.incidentCounters.M}`;
          this.logEvent('support', 'C-1', `${this.actorName(m.from)} requested medical support at ${site.name}; dispatching a medical team (${id})`);
          const inc = this.createIncident({ id, type: 'medical', site: site.name, severity: 2, priority: 20, note: 'casualties found by rescue team' });
          inc.history.push({ t, text: `Follow-up to rescue request from ${this.actorName(m.from)}` });
        }
      }
    }

    // Failure detection by heartbeat timeout (guardrail)
    for (const a of this.agents) {
      if (a.role === 'coordinator' || a.failed) continue;
      if (t - a.lastSeen > AGENT_LIMITS.heartbeatTimeout) {
        const hadTask = a.taskId;
        this.failAgent(a, 'heartbeat timeout');
        if (hadTask) {
          const inc = this.incidents.find((i) => i.id === hadTask);
          if (inc && inc.status !== 'completed') {
            inc.units = inc.units.filter((u) => u !== a.id);
            inc.assignedTo = inc.units[0] ?? null;
            inc.retries++;
            this.stats.tasksReassigned++;
            this.stats.taskFailures++;
            if (!inc.units.length) {
              inc.status = 'pending';
              inc.nextAnnounceAt = t;
              this.logEvent('recovery', 'C-1', `Reassigning unfinished task ${inc.id} from failed ${a.name}`);
            } else {
              inc.nextSupportAt = t;
              this.logEvent('recovery', 'C-1', `${a.name} failed; ${inc.id} still covered by ${inc.units.length} unit(s), requesting a replacement`);
            }
            inc.history.push({ t, text: `${a.name} failed; task returned to allocation` });
          }
          a.taskId = null;
        }
        if (a.hydrantId) this.releaseHydrant(a);
      }
    }

    // Resolve auctions whose bidding window elapsed
    for (const [incId, auction] of [...this.auctions]) {
      if (t - auction.openedAt < AGENT_LIMITS.bidWindow) continue;
      this.auctions.delete(incId);
      const inc = this.incidents.find((i) => i.id === incId);
      if (!inc || inc.status === 'completed') continue;
      const valid = auction.proposals.filter((p) => {
        const a = this.agentById(p.agentId);
        return a && !a.failed && !a.silent && a.state === 'idle' && !a.taskId && auction.notified.includes(p.agentId) && !inc.units.includes(p.agentId);
      });
      if (!valid.length) {
        this.stats.noBidAuctions++;
        if (!inc.units.length) {
          inc.status = 'pending';
          inc.nextAnnounceAt = t + 1.0;
          this.logEvent('decision', 'C-1', `No valid bids for ${inc.id}; task returns to the queue`);
        } else {
          inc.nextSupportAt = t + 2.0;
          this.logEvent('decision', 'C-1', `No support unit available for ${inc.id}; existing units continue`);
        }
        continue;
      }
      valid.sort((x, y) => y.utility - x.utility || x.agentId.localeCompare(y.agentId));
      const win = valid[0];
      const agent = this.agentById(win.agentId);
      inc.units.push(agent.id);
      inc.assignedTo = inc.units[0];
      inc.status = 'assigned';
      inc.awardCount++;
      if (inc.assignedAt == null) inc.assignedAt = t;
      const bids = valid.map((v) => `${this.agentById(v.agentId).name} ${v.utility.toFixed(1)}`).join(', ');
      this.publish({
        from: 'C-1', to: agent.id, type: 'award',
        content: { incidentId: inc.id, utility: round1(win.utility) },
      });
      this.logEvent('decision', 'C-1', `Award ${inc.id} (priority ${inc.priority.toFixed(1)}) to ${agent.name}; bids: ${bids}`);
      inc.history.push({ t, text: `${agent.name} selected by Contract Net (utility ${win.utility.toFixed(1)}); bids: ${bids}` });
    }

    // Announce pending incidents (highest priority first)
    const pending = this.incidents.filter((i) => i.status === 'pending' && t >= i.nextAnnounceAt);
    pending.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
    for (const inc of pending) {
      if (this.auctions.has(inc.id)) continue;
      this.announce(inc);
    }

    // Multi-unit incidents: open a support auction while the incident still needs units
    for (const inc of this.incidents) {
      if (inc.status !== 'assigned' || inc.units.length >= inc.needUnits) continue;
      if (this.auctions.has(inc.id) || t < inc.nextSupportAt) continue;
      this.announce(inc, true);
    }

    // Dispatch resupply with the supply truck
    this.dispatchResupply();

    // Coordinator display phase
    if (this.finished) c.phase = 'COMPLETED';
    else if (this.auctions.size) c.phase = 'NEGOTIATING';
    else if (this.incidents.some((i) => i.status === 'pending')) c.phase = 'PLANNING';
    else c.phase = 'OBSERVING';
  }

  announce(inc, support = false) {
    const t = this.t;
    const spec = INCIDENT_SPECS[inc.type];
    const eligible = this.agents.filter((a) => a.role === spec.role && !a.failed && !a.silent && a.state === 'idle' && !inc.units.includes(a.id));
    inc.announceCount++;
    if (!eligible.length) {
      if (support) { inc.nextSupportAt = t + 1.5; return; }
      inc.status = 'pending';
      inc.nextAnnounceAt = t + 1.0;
      if (!inc.deferredLoggedAt || t - inc.deferredLoggedAt > 4) {
        inc.deferredLoggedAt = t;
        this.logEvent('decision', 'C-1', `${inc.id} waiting: no idle ${spec.label.toLowerCase()} unit available`);
      }
      return;
    }
    if (!support) inc.status = 'bidding';
    const auction = { incidentId: inc.id, openedAt: t, proposals: [], notified: eligible.map((a) => a.id), support };
    this.auctions.set(inc.id, auction);
    for (const a of eligible) {
      this.publish({
        from: 'C-1', to: a.id, type: 'cfp',
        content: {
          incidentId: inc.id, type: inc.type, site: inc.siteName, priority: round1(inc.priority),
          workRemaining: Math.ceil(inc.workRequired - inc.workDone), support, units: inc.units.length,
          pos: { x: round1(inc.x), z: round1(inc.z) },
        },
      });
    }
    this.logEvent('decision', 'C-1', `${support ? 'Support request' : 'Call for proposals'} ${inc.id} (priority ${inc.priority.toFixed(1)}) → ${eligible.map((a) => a.name).join(', ')}`);
  }

  // Coordinator dispatches the (non-agent) supply truck to deliver water / medical supplies
  dispatchResupply() {
    const truck = this.supplyTruck;
    if (truck.state !== 'idle') return;
    const req = this.resupplyQueue.find((r) => r.status === 'queued');
    if (!req) return;
    const requester = this.agentById(req.agentId);
    if (!requester || requester.failed || requester.silent) { req.status = 'cancelled'; return; }
    const cap = req.resource === 'water' ? AGENT_LIMITS.supplyWater : AGENT_LIMITS.supplySupplies;
    const amount = Math.min(cap, req.amount);
    truck.req = req;
    truck.cargo = { resource: req.resource, amount };
    truck.targetAgentId = requester.id;
    const ok = this.routeEntity(truck, requester.pos, 'to_requester');
    if (!ok) { truck.req = null; truck.cargo = null; truck.targetAgentId = null; return; }
    req.status = 'assigned';
    req.assignedAt = this.t;
    this.logEvent('decision', 'C-1', `Dispatch ${req.id}: supply truck delivering ${amount} ${req.resource} to ${requester.name}`);
    this.logEvent('task', 'TRUCK-1', `Loading ${amount} ${req.resource} at Supply Depot for ${requester.name}`);
  }

  updateSupplyTruck(dt) {
    const truck = this.supplyTruck;
    const depot = facility('LOGISTICS');
    if (truck.state === 'idle' || truck.state === 'returning') {
      if (truck.state === 'idle') {
        if (Math.hypot(truck.pos.x - depot.x, truck.pos.z - depot.z) > 1 && !truck.path.length) this.routeEntity(truck, depot, 'returning');
      } else {
        const arrived = this.advance(truck, dt);
        if (arrived) { truck.state = 'idle'; truck.path = []; }
      }
      return;
    }
    const req = truck.req;
    const requester = req ? this.agentById(req.agentId) : null;
    if (!req || !requester || requester.failed || requester.silent) {
      if (req) req.status = 'cancelled';
      this.logEvent('failure', 'C-1', `Delivery cancelled: ${requester ? requester.name : 'requester'} unavailable`);
      truck.req = null; truck.cargo = null; truck.targetAgentId = null;
      truck.path = [];
      truck.state = 'returning';
      return;
    }
    // follow the requester if it moves, and replan when a road becomes blocked
    const moved = !truck.target || Math.hypot(truck.target.x - requester.pos.x, truck.target.z - requester.pos.z) > 2.2;
    if (truck.routeVersion !== this.roadVersion || moved) {
      if (truck.routeVersion !== this.roadVersion) {
        this.stats.replans++;
        this.logEvent('adaptation', 'TRUCK-1', `Supply truck route replanned after road block`);
      }
      const ok = this.routeEntity(truck, requester.pos, 'to_requester');
      if (!ok) { truck.nextRetry = this.t + 2; return; }
    }
    const arrived = this.advance(truck, dt);
    if (!arrived) return;
    // deliver
    this.publish({
      from: 'TRUCK-1', to: requester.id, type: 'resupply.delivered',
      content: { reqId: req.id, resource: req.resource, amount: truck.cargo.amount },
    });
    req.status = 'delivered';
    this.stats.resupplyDelivered++;
    this.publish({ from: 'TRUCK-1', to: 'C-1', type: 'resupply.completed', content: { reqId: req.id, agentId: req.agentId } });
    this.logEvent('task', 'TRUCK-1', `Delivered ${req.id}: ${truck.cargo.amount} ${req.resource} to ${requester.name}`);
    truck.req = null; truck.cargo = null; truck.targetAgentId = null;
    truck.state = 'returning';
    truck.path = [];
  }

  // A crash: the agent stops acting and stops sending heartbeats. The coordinator only
  // notices after the heartbeat timeout (failure detection guardrail).
  disableAgent(agent) {
    if (agent.failed || agent.silent) return;
    agent.silent = true;
    agent.state = 'disabled';
    agent.phase = 'FAILED';
    agent.recoverAt = this.t + this.config.repairDelay;
    agent.path = [];
    this.logEvent('env', 'ENV', `${agent.name} (${agent.id}) went silent — no heartbeat`);
  }

  failAgent(agent, reason) {
    if (agent.failed) return;
    agent.failed = true;
    agent.silent = false;
    agent.failedAt = this.t;
    if (agent.recoverAt == null) agent.recoverAt = this.t + this.config.repairDelay;
    agent.state = 'failed';
    agent.phase = 'FAILED';
    agent.path = [];
    agent.proposalsBid = 0;
    this.stats.failuresDetected++;
    this.logEvent('failure', 'C-1', `Agent failure detected: ${agent.name} (${reason})`);
    this.publish({ from: 'C-1', to: 'all', type: 'agent.failed', content: { agentId: agent.id, reason } });
  }

  repairAgent(agent) {
    if (!agent || (!agent.failed && !agent.silent)) return;
    const wasFailed = agent.failed;
    agent.failed = false;
    agent.silent = false;
    agent.failedAt = null;
    agent.recoverAt = null;
    agent.state = 'idle';
    agent.phase = 'RECOVERING';
    agent.recoverUntil = this.t + AGENT_LIMITS.recoveryPhaseTime;
    agent.lastSeen = this.t;
    agent.heartbeatTimer = 0;
    if (wasFailed) this.stats.recoveries++;
    this.logEvent('recovery', 'ENV', `${agent.name} repaired and back in service`);
    this.publish({ from: agent.id, to: 'C-1', type: 'agent.recovered', content: { agentId: agent.id } });
  }

  injectFailure(agentId) {
    const a = this.agentById(agentId);
    if (!a || a.role === 'coordinator' || a.failed || a.silent) return false;
    this.logEvent('env', 'UI', `Operator reported ${a.name} unavailable`);
    this.disableAgent(a);
    return true;
  }

  // UI action: trigger a failure on an active field agent (prefers busy ones)
  triggerFailure() {
    const idleAt = (a) => (BUSY_STATES.has(a.state) ? 0 : a.taskId ? 1 : 2);
    const pool = this.agents.filter((a) => a.role !== 'coordinator' && !a.failed && !a.silent).sort((a, b) => idleAt(a) - idleAt(b) || a.id.localeCompare(b.id));
    if (!pool.length) return null;
    this.injectFailure(pool[0].id);
    return pool[0].id;
  }

  // ---------- field agents ----------
  updateFieldAgent(agent, dt) {
    const t = this.t;

    if (agent.silent) {
      agent.path = [];
      agent.phase = 'FAILED';
      const boxS = this.inboxes.get(agent.id);
      boxS.length = 0;
      return;
    }

    if (agent.failed) {
      if (agent.recoverAt != null && t >= agent.recoverAt) this.repairAgent(agent);
      agent.path = [];
      agent.phase = 'FAILED';
      const box = this.inboxes.get(agent.id);
      box.length = 0;
      return;
    }

    // phase timers
    if (agent.phase === 'RECOVERING' && t >= agent.recoverUntil) agent.phase = 'IDLE';
    if (agent.phase === 'COMPLETED' && t >= agent.completedUntil) agent.phase = 'IDLE';
    if (agent.phase === 'NEGOTIATING' && t >= agent.negotiatingUntil && !agent.taskId) { agent.phase = 'IDLE'; agent.negotiatingUntil = 0; }
    if (agent.phase === 'ASSIGNED' && agent.state === 'en_route' && t >= agent.phaseUntil) agent.phase = 'MOVING';
    if (agent.phase === 'ASSIGNED' && agent.state !== 'en_route') agent.phase = 'IDLE';

    if (BUSY_STATES.has(agent.state)) agent.busyTime += dt;

    // Heartbeat
    agent.heartbeatTimer += dt;
    if (agent.heartbeatTimer >= AGENT_LIMITS.heartbeatInterval) {
      agent.heartbeatTimer = 0;
      this.publish({
        from: agent.id, to: 'C-1', type: 'status',
        content: { state: agent.state, taskId: agent.taskId, pos: [round1(agent.pos.x), round1(agent.pos.z)], water: round1(agent.water), supplies: round1(agent.supplies) },
      });
    }

    // Process inbox
    const inbox = this.inboxes.get(agent.id);
    const msgs = inbox.splice(0, inbox.length);
    const cfps = [];
    for (const m of msgs) {
      switch (m.type) {
        case 'cfp': cfps.push(m); break;
        case 'award': this.onAward(agent, m); break;
        case 'resupply.delivered': {
          if (m.content.resource === 'water') agent.water = Math.min(AGENT_LIMITS.waterMax, agent.water + m.content.amount);
          else agent.supplies = Math.min(AGENT_LIMITS.suppliesMax, agent.supplies + m.content.amount);
          this.logEvent('task', agent.id, `Resupply received: +${round1(m.content.amount)} ${m.content.resource} (${m.content.reqId})`);
          if (agent.state === 'waiting_resupply') {
            agent.state = agent.taskId ? 'working' : 'idle';
            agent.phase = agent.taskId ? 'EXECUTING' : 'IDLE';
            agent.waitTimer = 0;
            if (agent.taskId) this.noteDecision(agent, `Resumed ${agent.taskId} after resupply delivery`);
          }
          break;
        }
        case 'road.blocked': {
          if (agent.state === 'en_route') this.noteDecision(agent, `Road ${m.content.road} reported blocked; checking my route`);
          break;
        }
        case 'agent.failed': break;
        default: break;
      }
    }
    if (cfps.length) this.handleCfps(agent, cfps);

    // State machine
    switch (agent.state) {
      case 'idle': this.idleBehavior(agent); break;
      case 'en_route': this.enRouteBehavior(agent, dt); break;
      case 'working': this.workingBehavior(agent, dt); break;
      case 'refilling': this.refillingBehavior(agent, dt); break;
      case 'refill_wait': this.refillWaitBehavior(agent); break;
      case 'restocking': this.restockingBehavior(agent, dt); break;
      case 'waiting_resupply': this.waitResupplyBehavior(agent, dt); break;
      default: break;
    }
  }

  handleCfps(agent, cfps) {
    const options = [];
    const declines = [];
    for (const m of cfps) {
      const inc = this.incidents.find((i) => i.id === m.content.incidentId);
      const auction = inc ? this.auctions.get(inc.id) : null;
      if (!inc || !auction || !auction.notified.includes(agent.id) || inc.status === 'completed') continue;
      const spec = INCIDENT_SPECS[inc.type];
      if (inc.units.includes(agent.id)) continue; // guardrail: never bid on a task already held
      if (agent.state !== 'idle' || agent.taskId) { declines.push([inc, 'agent busy']); continue; }
      if (agent.capability !== spec.capability) { declines.push([inc, 'capability mismatch']); continue; }
      const u = this.evaluateUtility(agent, inc);
      if (!u.ok) { declines.push([inc, u.reason]); continue; }
      options.push({ inc, utility: u.value, reason: u.reason });
    }
    if (options.length) {
      options.sort((a, b) => b.utility - a.utility || a.inc.id.localeCompare(b.inc.id));
      const best = options[0];
      agent.proposalsBid++;
      agent.phase = 'NEGOTIATING';
      agent.negotiatingUntil = this.t + AGENT_LIMITS.bidWindow + 1.2;
      this.noteDecision(agent, `Bid on ${best.inc.id} (${best.inc.siteName}) — ${best.reason} (utility ${best.utility.toFixed(1)})`);
      const dist = Math.hypot(agent.pos.x - best.inc.x, agent.pos.z - best.inc.z);
      this.publish({
        from: agent.id, to: 'C-1', type: 'proposal',
        content: { incidentId: best.inc.id, utility: round1(best.utility), eta: round1(dist / agent.speed) },
      });
      this.logEvent('decision', agent.id, `Bid on ${best.inc.id} with utility ${best.utility.toFixed(1)} — ${best.reason}`);
      for (const o of options.slice(1)) {
        this.publish({ from: agent.id, to: 'C-1', type: 'refuse', content: { incidentId: o.inc.id, reason: `committed to higher-utility ${best.inc.id}` } });
        this.stats.conflictsResolved++;
        this.logEvent('conflict', agent.id, `Declined ${o.inc.id}: committed to ${best.inc.id} (utility conflict resolved)`);
      }
    }
    for (const [inc, reason] of declines) {
      this.publish({ from: agent.id, to: 'C-1', type: 'refuse', content: { incidentId: inc.id, reason } });
      this.logEvent('decision', agent.id, `Declined ${inc.id}: ${reason}`);
    }
  }

  // Utility-based bid: priority, distance, capability, workload and resources
  evaluateUtility(agent, inc) {
    const dist = Math.hypot(agent.pos.x - inc.x, agent.pos.z - inc.z);
    const remaining = inc.workRequired - inc.workDone;
    const need = resourceRequired(inc.type, remaining);
    let penalty = 0;
    const reasons = [];
    if (inc.type === 'fire') {
      if (agent.water < 12) return { ok: false, reason: 'insufficient water' };
      const short = Math.max(0, need - agent.water);
      penalty = short * 0.12;
      reasons.push(short > 0 ? 'tank may need resupply' : 'enough water');
    } else if (inc.type === 'medical') {
      if (agent.supplies < 1) return { ok: false, reason: 'insufficient medical supplies' };
      const short = Math.max(0, need - agent.supplies);
      penalty = short * 1.2;
      reasons.push(short > 0 ? 'supplies may run short' : 'supplies available');
    } else {
      reasons.push('rescue kit ready');
    }
    const value = inc.priority * 1.6 - dist * 0.22 - penalty;
    const priorityWord = inc.priority >= 34 ? 'critical' : inc.priority >= 23 ? 'high' : 'moderate';
    reasons.unshift(`${priorityWord} priority ${inc.priority.toFixed(0)}`, dist < 28 ? 'close' : `far (${dist.toFixed(0)} m)`);
    return { ok: true, value, reason: reasons.join(', ') };
  }

  onAward(agent, m) {
    const inc = this.incidents.find((i) => i.id === m.content.incidentId);
    if (!inc) return;
    const valid = !agent.failed && !agent.silent && agent.state === 'idle' && !agent.taskId && inc.status === 'assigned' && inc.units.includes(agent.id);
    if (!valid) {
      this.publish({
        from: agent.id, to: 'C-1', type: 'refuse',
        content: { incidentId: inc.id, reason: 'invalid_award', detail: agent.failed ? 'agent failed' : agent.taskId ? 'agent already holds a task' : `agent state ${agent.state}` },
      });
      return;
    }
    agent.taskId = inc.id;
    agent.attempts = 0;
    agent.phase = 'ASSIGNED';
    agent.phaseUntil = this.t + 0.4;
    agent.negotiatingUntil = 0;
    this.noteDecision(agent, `Accepted ${inc.id} at ${inc.siteName} (assignment utility ${m.content.utility}); planning route`);
    const ok = this.setAgentTarget(agent, 'incident', inc.id, { x: inc.x, z: inc.z });
    if (!ok) {
      agent.taskId = null;
      agent.phase = 'IDLE';
      this.publish({ from: agent.id, to: 'C-1', type: 'refuse', content: { incidentId: inc.id, reason: 'invalid_award', detail: 'no route' } });
      return;
    }
    this.publish({ from: agent.id, to: 'C-1', type: 'award.accepted', content: { incidentId: inc.id } });
    this.logEvent('task', agent.id, `Accepted ${inc.id} (${inc.type} at ${inc.siteName}); en route`);
  }

  idleBehavior(agent) {
    if (agent.taskId) {
      const inc = this.incidents.find((i) => i.id === agent.taskId);
      if (inc && inc.status !== 'completed') {
        if (this.setAgentTarget(agent, 'incident', inc.id, { x: inc.x, z: inc.z })) {
          this.noteDecision(agent, `Returning to unfinished task ${inc.id} at ${inc.siteName}`);
          return;
        }
      }
      agent.taskId = null;
    }
    // Proactive self-maintenance (autonomous decision, no coordinator instruction)
    if (agent.role === 'firefighter' && agent.water < AGENT_LIMITS.lowWaterThreshold) {
      const hyd = this.nearestHydrant(agent);
      if (this.setAgentTarget(agent, 'hydrant', hyd.id, hyd)) {
        this.noteDecision(agent, `Water low (${round1(agent.water)}); going to ${hyd.name} to refill proactively`);
        return;
      }
    }
    if (agent.role === 'medical' && agent.supplies < AGENT_LIMITS.lowSuppliesThreshold) {
      const depot = facility('MEDDEPOT');
      if (this.setAgentTarget(agent, 'meddepot', 'MEDDEPOT', depot, 'restocking')) {
        agent.phase = 'MOVING';
        this.noteDecision(agent, `Supplies low (${round1(agent.supplies)}); going to Medical Store to restock`);
        return;
      }
    }
    if (agent.phase !== 'RECOVERING' && agent.phase !== 'COMPLETED') agent.phase = 'IDLE';
  }

  nearestHydrant(agent) {
    const hydrants = FACILITIES.filter((f) => f.kind === 'hydrant');
    let best = hydrants[0], bestScore = Infinity;
    for (const h of hydrants) {
      const d = Math.hypot(h.x - agent.pos.x, h.z - agent.pos.z);
      const hState = this.hydrants.get(h.id);
      const lockedByOther = this.hydrantLocks.has(h.id) && this.hydrantLocks.get(h.id) !== agent.id;
      const wait = lockedByOther ? 25 : 0;
      const dry = hState && hState.reserve < 12 ? 40 : 0;
      if (d + wait + dry < bestScore) { bestScore = d + wait + dry; best = h; }
    }
    return best;
  }

  enRouteBehavior(agent, dt) {
    // Environmental change: roads may be blocked → replan immediately
    if (agent.routeVersion !== this.roadVersion) {
      const target = agent.target;
      const kind = agent.targetKind, id = agent.targetId;
      if (target) {
        const state = kind === 'meddepot' ? 'restocking' : 'en_route';
        const ok = this.setAgentTarget(agent, kind, id, target, state);
        if (ok) {
          if (kind !== 'meddepot') agent.phase = 'MOVING';
          this.stats.replans++;
          this.noteDecision(agent, `Route to ${this.targetName(kind, id)} replanned after a road block`);
          this.logEvent('adaptation', agent.id, `Route to ${this.targetName(kind, id)} replanned after road block`);
        } else {
          // No route at all: report failure
          if (kind === 'incident' && agent.taskId) {
            const inc = this.incidents.find((i) => i.id === agent.taskId);
            const failedId = inc ? inc.id : id;
            agent.taskId = null;
            agent.state = 'idle';
            agent.phase = 'IDLE';
            this.noteDecision(agent, `No accessible route to ${failedId}; returning task to the coordinator`);
            this.publish({ from: agent.id, to: 'C-1', type: 'task.failed', content: { incidentId: failedId, reason: 'no route' } });
            this.logEvent('failure', agent.id, `No route to ${failedId}; reporting failure`);
          } else {
            agent.state = 'idle';
            agent.path = [];
            agent.phase = 'IDLE';
          }
          return;
        }
      }
    }
    const arrived = this.advance(agent, dt);
    if (!arrived) return;
    if (agent.targetKind === 'incident') {
      const inc = this.incidents.find((i) => i.id === agent.taskId);
      if (!inc || inc.status === 'completed') {
        agent.taskId = null; agent.state = 'idle'; agent.phase = 'COMPLETED'; agent.completedUntil = this.t + 2;
        this.noteDecision(agent, 'Incident already resolved on arrival; standing down');
        return;
      }
      agent.state = 'working';
      agent.phase = 'EXECUTING';
      this.noteDecision(agent, `On scene at ${inc.siteName}; executing ${inc.id}`);
      this.logEvent('task', agent.id, `Arrived on scene at ${inc.siteName}; started work on ${inc.id}`);
      inc.history.push({ t: this.t, text: `${agent.name} arrived on scene` });
    } else if (agent.targetKind === 'hydrant') {
      const hyd = facility(agent.targetId);
      const holder = this.hydrantLocks.get(hyd.id);
      if (!holder || holder === agent.id) {
        this.hydrantLocks.set(hyd.id, agent.id);
        agent.hydrantId = hyd.id;
        agent.state = 'refilling';
        agent.phase = 'EXECUTING';
        this.logEvent('decision', agent.id, `Refilling water at ${hyd.name}`);
      } else {
        agent.state = 'refill_wait';
        agent.phase = 'WAITING';
        agent.refillWaitLogged = false;
        this.logEvent('conflict', agent.id, `${hyd.name} busy (held by ${this.actorName(holder)}); waiting for the refill slot`);
        this.noteDecision(agent, `${hyd.name} is occupied by ${this.actorName(holder)}; waiting`);
      }
    } else if (agent.targetKind === 'meddepot') {
      agent.state = 'restocking';
      agent.phase = 'EXECUTING';
    }
  }

  targetName(kind, id) {
    if (kind === 'incident') return id;
    if (kind === 'hydrant') return `${facility(id)?.name ?? id}`;
    if (kind === 'meddepot') return 'Medical Store';
    if (kind === 'depot') return 'Supply Depot';
    return id;
  }

  workingBehavior(agent, dt) {
    if (agent.taskId == null) { agent.state = 'idle'; return; }
    const inc = this.incidents.find((i) => i.id === agent.taskId);
    if (!inc || inc.status === 'completed') {
      agent.taskId = null; agent.state = 'idle'; agent.phase = 'COMPLETED'; agent.completedUntil = this.t + 2.5;
      return;
    }
    const spec = INCIDENT_SPECS[inc.type];

    // Resource check → ask coordinator for resupply
    if (spec.resource === 'water' && agent.water <= 0.3) { this.requestResupply(agent, inc, 'water'); return; }
    if (spec.resource === 'supplies' && agent.supplies < 0.15) { this.requestResupply(agent, inc, 'supplies'); return; }

    // Action failure (stochastic, seeded): setbacks and retry limit
    if (this.actionRng.float() < 0.0035) {
      this.stats.actionFailures++;
      agent.attempts++;
      const setback = Math.min(inc.workDone, inc.workRequired * 0.15);
      inc.workDone -= setback;
      this.logEvent('failure', agent.id, `Action failed on ${inc.id} (attempt ${agent.attempts}); progress set back ${round1(setback)}`);
      this.noteDecision(agent, `Action failed on ${inc.id} (attempt ${agent.attempts}); setback ${round1(setback)} work units`);
      if (agent.attempts > AGENT_LIMITS.maxActionAttempts) {
        this.stats.abandonedTasks++;
        this.stats.taskFailures++;
        inc.units = inc.units.filter((u) => u !== agent.id);
        inc.assignedTo = inc.units[0] ?? null;
        inc.retries++;
        if (!inc.units.length) { inc.status = 'pending'; inc.nextAnnounceAt = this.t; } else inc.nextSupportAt = 0;
        const failedId = inc.id;
        agent.taskId = null;
        agent.state = 'idle';
        agent.phase = 'IDLE';
        this.publish({ from: agent.id, to: 'C-1', type: 'task.failed', content: { incidentId: failedId, reason: 'retry limit reached' } });
        this.logEvent('adaptation', agent.id, `Retry limit reached; abandoning ${failedId} for reassignment`);
      } else {
        this.logEvent('adaptation', agent.id, `Retrying ${inc.id}`);
      }
      return;
    }

    // Do work (collaborative: every working unit adds progress)
    const remaining = inc.workRequired - inc.workDone;
    const progress = Math.min(remaining, spec.workRate * dt);
    inc.workDone += progress;
    if (spec.resource === 'water') {
      const used = spec.resourcePerWork * progress;
      agent.water = Math.max(0, agent.water - used);
      this.stats.waterUsed += used;
    }
    if (spec.resource === 'supplies') {
      const used = spec.resourcePerWork * progress;
      agent.supplies = Math.max(0, agent.supplies - used);
      this.stats.suppliesUsed += used;
    }

    if (inc.workDone >= inc.workRequired - 1e-6) {
      inc.status = 'completed';
      inc.workDone = inc.workRequired;
      inc.completedAt = this.t;
      if (!inc.units.includes(agent.id)) inc.units.push(agent.id);
      inc.assignedTo = inc.units[0];
      const doneId = inc.id;
      inc.history.push({ t: this.t, text: `Resolved by ${inc.units.map((u) => this.actorName(u)).join(' and ')}` });
      agent.taskId = null;
      agent.attempts = 0;
      agent.state = 'idle';
      agent.phase = 'COMPLETED';
      agent.completedUntil = this.t + 2.5;
      this.noteDecision(agent, `Completed ${doneId} at ${inc.siteName}`);
      this.publish({ from: agent.id, to: 'C-1', type: 'task.complete', content: { incidentId: doneId } });
      this.logEvent('task', agent.id, `Completed ${doneId} at ${inc.siteName}`);

      // Cross-role collaboration: rescue team requests medical support for casualties
      if (inc.type === 'rescue' && inc.severity >= 2) {
        this.publish({
          from: agent.id, to: 'C-1', type: 'support.request',
          content: { incidentId: inc.id, need: 'medical', site: inc.siteName },
        });
        this.noteDecision(agent, `Requested medical support for casualties found at ${inc.siteName}`);
      }
    }
  }

  requestResupply(agent, inc, resource) {
    const remaining = inc.workRequired - inc.workDone;
    const need = Math.max(1, resourceRequired(inc.type, remaining) - Math.floor(resource === 'water' ? agent.water : agent.supplies));
    const cap = resource === 'water' ? AGENT_LIMITS.supplyWater : AGENT_LIMITS.supplySupplies;
    const amount = Math.min(cap, need);
    agent.resupplyReqId = null;
    agent.state = 'waiting_resupply';
    agent.phase = 'WAITING';
    agent.waitTimer = 0;
    this.noteDecision(agent, `Out of ${resource} on ${inc.id}; requesting ${amount} ${resource} from the coordinator`);
    this.logEvent('decision', agent.id, `Out of ${resource} on ${inc.id}; requesting ${amount} ${resource} from logistics`);
    this.publish({ from: agent.id, to: 'C-1', type: 'resupply.request', content: { resource, amount, incidentId: inc.id } });
  }

  waitResupplyBehavior(agent, dt) {
    agent.waitTimer += dt;
    if (agent.state === 'waiting_resupply' && agent.phase !== 'WAITING') agent.phase = 'WAITING';
    if (agent.waitTimer > AGENT_LIMITS.resupplyWaitTimeout) {
      // Adaptation: fall back to self-service
      const inc = agent.taskId ? this.incidents.find((i) => i.id === agent.taskId) : null;
      if (agent.role === 'firefighter') {
        const hyd = this.nearestHydrant(agent);
        this.logEvent('adaptation', agent.id, `Resupply timed out; falling back to self-refill at ${hyd.name}`);
        this.noteDecision(agent, `Resupply did not arrive; going to ${hyd.name} to refill directly`);
        if (this.setAgentTarget(agent, 'hydrant', hyd.id, hyd)) agent.phase = 'MOVING';
        else agent.phase = 'IDLE';
      } else if (agent.role === 'medical') {
        const depot = facility('MEDDEPOT');
        this.logEvent('adaptation', agent.id, 'Resupply timed out; falling back to Medical Store restock');
        this.noteDecision(agent, 'Resupply did not arrive; going to Medical Store to restock directly');
        if (this.setAgentTarget(agent, 'meddepot', 'MEDDEPOT', depot, 'restocking')) agent.phase = 'MOVING';
      } else {
        agent.state = inc ? 'working' : 'idle';
        agent.phase = inc ? 'EXECUTING' : 'IDLE';
      }
    }
  }

  refillingBehavior(agent, dt) {
    const hyd = facility(agent.hydrantId);
    const hState = this.hydrants.get(hyd.id);
    const room = AGENT_LIMITS.waterMax - agent.water;
    const draw = Math.min(room, AGENT_LIMITS.refillRate * dt, hState.reserve);
    agent.water = Math.min(AGENT_LIMITS.waterMax, agent.water + draw);
    hState.reserve = Math.max(0, hState.reserve - draw);
    if (agent.water >= AGENT_LIMITS.waterMax - 0.01) {
      this.releaseHydrant(agent);
      this.logEvent('decision', agent.id, `Tank full at ${hyd.name}`);
      this.noteDecision(agent, `Tank full at ${hyd.name}`);
      if (agent.taskId) {
        const inc = this.incidents.find((i) => i.id === agent.taskId);
        if (inc && inc.status !== 'completed') {
          if (this.setAgentTarget(agent, 'incident', inc.id, { x: inc.x, z: inc.z })) {
            this.noteDecision(agent, `Back to task ${inc.id} with a full tank`);
            return;
          }
        }
        agent.taskId = null;
      }
      agent.state = 'idle';
      agent.phase = 'IDLE';
    } else if (hState.reserve <= 0.5) {
      // Limited water supply: hydrant ran dry → adapt by finding another source
      this.releaseHydrant(agent);
      const next = this.nearestHydrant(agent);
      this.logEvent('failure', agent.id, `${hyd.name} is dry; water supply exhausted there`);
      this.noteDecision(agent, `${hyd.name} ran dry; switching to ${next.name}`);
      if (this.setAgentTarget(agent, 'hydrant', next.id, next)) agent.phase = 'MOVING';
      else { agent.state = 'idle'; agent.phase = 'IDLE'; }
    }
  }

  refillWaitBehavior(agent) {
    const target = facility(agent.targetId || 'HYD1');
    const holder = this.hydrantLocks.get(target.id);
    if (!holder || holder === agent.id) {
      this.hydrantLocks.set(target.id, agent.id);
      agent.hydrantId = target.id;
      agent.state = 'refilling';
      agent.phase = 'EXECUTING';
      agent.refillWaitLogged = true;
      this.stats.conflictsResolved++;
      this.logEvent('conflict', agent.id, `Refill slot at ${target.name} granted; resource conflict resolved`);
      this.noteDecision(agent, `Refill slot at ${target.name} granted`);
    }
  }

  releaseHydrant(agent) {
    if (agent.hydrantId && this.hydrantLocks.get(agent.hydrantId) === agent.id) {
      this.hydrantLocks.delete(agent.hydrantId);
    }
    agent.hydrantId = null;
  }

  restockingBehavior(agent, dt) {
    // Medical agent restocking at the Medical Store
    if (agent.routeVersion !== this.roadVersion && agent.targetKind === 'meddepot' && agent.target) {
      if (this.setAgentTarget(agent, 'meddepot', 'MEDDEPOT', agent.target, 'restocking')) {
        agent.phase = 'MOVING';
        this.stats.replans++;
        this.logEvent('adaptation', agent.id, 'Route to Medical Store replanned after road block');
      }
    }
    if (agent.path.length) {
      const arrived = this.advance(agent, dt);
      if (!arrived) return;
    }
    this.medDepotBusy = null;
    agent.supplies = Math.min(AGENT_LIMITS.suppliesMax, AGENT_LIMITS.medicalRestock);
    agent.phase = 'EXECUTING';
    this.logEvent('decision', agent.id, `Restocked medical supplies to ${agent.supplies}`);
    this.noteDecision(agent, `Restocked medical supplies to ${agent.supplies}`);
    if (agent.taskId) {
      const inc = this.incidents.find((i) => i.id === agent.taskId);
      if (inc && inc.status !== 'completed' && this.setAgentTarget(agent, 'incident', inc.id, { x: inc.x, z: inc.z })) {
        this.noteDecision(agent, `Back to task ${inc.id} after restock`);
        return;
      }
      agent.taskId = null;
    }
    agent.state = 'idle';
    agent.phase = 'IDLE';
  }

  // ---------- incidents ----------
  updateIncidents() {
    const t = this.t;
    for (const inc of this.incidents) {
      if (inc.status === 'completed') continue;
      const age = t - inc.createdAt;
      inc.priority = inc.severity * 10 + Math.min(20, age * 0.5);
      // Escalation: emergencies that stay unresolved get worse
      const newSeverity = Math.min(3, inc.baseSeverity + Math.floor(age / 45));
      if (newSeverity > inc.severity) {
        inc.severity = newSeverity;
        inc.workRequired = workRequired(inc.type, newSeverity);
        inc.needUnits = Math.max(inc.needUnits, unitsRequired(inc.type, newSeverity));
        this.stats.escalations++;
        this.logEvent('event', 'ENV', `${inc.id} escalated to severity ${newSeverity} after ${Math.round(age)} s unresolved`);
        inc.history.push({ t, text: `Escalated to severity ${newSeverity} because response was delayed` });
      }
    }
  }

  // ---------- metrics (all computed from recorded events/state) ----------
  computeMetrics() {
    const created = this.incidents.length;
    const completed = this.incidents.filter((i) => i.status === 'completed').length;
    const pending = this.incidents.filter((i) => i.status === 'pending').length;
    const bidding = this.incidents.filter((i) => i.status === 'bidding').length;
    const assigned = this.incidents.filter((i) => i.status === 'assigned').length;
    const responded = this.incidents.filter((i) => i.assignedAt != null);
    const avgResponseTime = responded.length ? responded.reduce((s, i) => s + (i.assignedAt - i.createdAt), 0) / responded.length : 0;
    const completedList = this.incidents.filter((i) => i.status === 'completed' && i.completedAt != null);
    const avgCompletionTime = completedList.length
      ? completedList.reduce((s, i) => s + (i.completedAt - i.createdAt), 0) / completedList.length : 0;
    const fast = completedList.filter((i) => i.assignedAt != null && i.assignedAt - i.createdAt <= 10).length;

    const field = this.agents.filter((a) => a.role !== 'coordinator');
    const elapsed = Math.max(this.elapsed, 0.001);
    const busy = field.reduce((s, a) => s + a.busyTime, 0);
    const utilization = field.length ? (busy / (elapsed * field.length)) * 100 : 0;
    const utilizationByAgent = {};
    for (const a of field) utilizationByAgent[a.id] = round1((a.busyTime / elapsed) * 100);
    const utilizationByRole = {};
    for (const role of ['firefighter', 'rescue', 'medical']) {
      const list = field.filter((a) => a.role === role);
      if (list.length) utilizationByRole[role] = round1((list.reduce((s, a) => s + a.busyTime, 0) / (elapsed * list.length)) * 100);
    }

    return {
      t: round1(this.t),
      elapsed: round1(elapsed),
      created,
      completed,
      pending,
      bidding,
      active: assigned,
      activeEmergencies: created - completed,
      completionRate: created ? round1((completed / created) * 100) : 0,
      avgResponseTime: round2(avgResponseTime),
      avgCompletionTime: round2(avgCompletionTime),
      respondedCount: responded.length,
      responseEffectiveness: created ? round1((fast / created) * 100) : 0,
      messagesTotal: this.messagesTotal,
      controlMessages: this.controlMessages,
      avgCommDelay: this.stats.commDelayCount ? round2(this.stats.commDelaySum / this.stats.commDelayCount) : 0,
      utilization: round1(utilization),
      utilizationByAgent,
      utilizationByRole,
      failuresDetected: this.stats.failuresDetected,
      recoveries: this.stats.recoveries,
      tasksReassigned: this.stats.tasksReassigned,
      failedTasks: this.stats.taskFailures,
      actionFailures: this.stats.actionFailures,
      conflictsResolved: this.stats.conflictsResolved,
      invalidAssignments: this.stats.invalidAssignments,
      replans: this.stats.replans,
      escalations: this.stats.escalations,
      noBidAuctions: this.stats.noBidAuctions,
      abandonedTasks: this.stats.abandonedTasks,
      roadsBlocked: this.stats.roadsBlocked,
      faultInjected: this.stats.faultInjected,
      resupplyRequests: this.stats.resupplyRequests,
      resupplyDelivered: this.stats.resupplyDelivered,
      supportRequests: this.stats.supportRequests,
      waterUsed: round1(this.stats.waterUsed),
      suppliesUsed: round2(this.stats.suppliesUsed),
      population: this.config.population,
      load: this.config.load,
      seed: this.config.seed,
      outcome: this.outcome ?? (this.t === 0 ? 'ready' : 'running'),
    };
  }

  maybeSnapshot() {
    if (this.t < this.nextSnapshotAt) return;
    while (this.nextSnapshotAt <= this.t) this.nextSnapshotAt += 2;
    const m = this.computeMetrics();
    this.snapshots.push({
      t: m.t, created: m.created, completed: m.completed, controlMessages: m.controlMessages,
      avgResponseTime: m.avgResponseTime, utilization: m.utilization, active: m.active + m.pending + m.bidding,
    });
    if (this.snapshots.length > 200) this.snapshots.shift();
  }

  checkEnd() {
    if (this.finished) return;
    const unresolved = this.incidents.some((i) => i.status !== 'completed');
    if (this.t >= this.config.spawnEnd && !unresolved && this.auctions.size === 0 && this.pending.length === 0) {
      this.finished = true;
      this.outcome = 'completed';
      this.logEvent('system', 'ENV', `All emergencies resolved at t=${this.t} s`);
    } else if (this.t >= this.config.maxTime) {
      this.finished = true;
      this.outcome = 'timeout';
      this.logEvent('system', 'ENV', `Run ended at the time limit t=${this.t} s with ${this.incidents.filter((i) => i.status !== 'completed').length} unresolved`);
    }
  }

  runHeadless(dt = 0.1) {
    let guard = 0;
    while (!this.finished && guard++ < 5000) this.step(dt);
    return this.computeMetrics();
  }
}

function clampSeverity(s) {
  return Math.max(1, Math.min(3, Math.round(s || 1)));
}
