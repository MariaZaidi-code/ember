// Pure simulation engine (no rendering, no DOM) so it can run in the browser or in Node.
import { RNG } from './rng.js';
import {
  NODES, EDGES, ROAD_NAMES, SITES, FACILITIES, ROLE_SPECS, INCIDENT_SPECS,
  AGENT_LIMITS, facility, workRequired, resourceRequired, agentDefs,
} from './config.js';

const FIELD_BUSY_STATES = new Set(['en_route', 'working', 'refilling', 'restocking', 'delivering']);
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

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
    };
    this.rng = new RNG(this.config.seed);
    // Separate RNG stream for action outcomes so the environment sequence stays comparable across experiments
    this.actionRng = new RNG((this.config.seed + 7777) >>> 0);
    this.t = 0;
    this.finished = false;
    this.outcome = null;

    // Road network and blocked roads (environmental challenge)
    this.edges = EDGES.map(([a, b], i) => ({ id: `${a}|${b}`, a, b, name: ROAD_NAMES[i % ROAD_NAMES.length], blocked: false }));
    this.blocked = new Set();
    this.roadVersion = 0;
    this.roadBlockSchedule = [0.2, 18]; // sim times at which a road gets blocked
    this.roadBlockIdx = 0;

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

    // Logs / accounting
    this.log = [];
    this.logSeq = 0;
    this.messagesTotal = 0;
    this.controlMessages = 0;
    this.msgSeq = 0;
    this.stats = {
      failuresDetected: 0, tasksReassigned: 0, actionFailures: 0, conflictsResolved: 0,
      invalidAssignments: 0, replans: 0, escalations: 0, noBidAuctions: 0,
      abandonedTasks: 0, roadsBlocked: 0, faultInjected: 0, resupplyRequests: 0, resupplyDelivered: 0,
    };
    this.pendingSites = new Set();
    this.burstSchedule = this.config.load === 'high'
      ? [{ t: 12, types: ['fire', 'fire'] }, { t: 24, types: ['medical', 'medical'] }, { t: 38, types: ['fire', 'rescue'] }, { t: 52, types: ['fire', 'fire'] }]
      : [{ t: 12, types: ['fire', 'fire'] }, { t: 38, types: ['fire', 'rescue'] }];
    this.burstIdx = 0;
    this.snapshots = [];
    this.nextSnapshotAt = 2;
    this.nextSpawnAt = 0.8;
    this.faultTriggered = false;
    this.elapsed = 0;

    this.logEvent('system', 'ENV', `Simulation created: seed=${this.config.seed}, agents=${this.config.population}, load=${this.config.load}`);
  }

  // ---------- setup ----------
  buildAgents() {
    const defs = agentDefs(this.config.population);
    const depot = facility('LOGISTICS');
    const agents = [];
    let idx = 0;
    for (const [role, count] of defs) {
      for (let i = 0; i < count; i++) {
        const spec = ROLE_SPECS[role];
        let x, z;
        if (role === 'coordinator') {
          const cmd = facility('COMMAND');
          x = cmd.x; z = cmd.z;
        } else {
          const angle = (idx * 47 * Math.PI) / 180;
          x = Math.min(96, Math.max(4, depot.x + Math.cos(angle) * 5));
          z = Math.min(96, Math.max(4, depot.z + Math.sin(angle) * 5));
          idx++;
        }
        const id = `${spec.prefix}-${i + 1}`;
        agents.push({
          id, role, capability: spec.capability, label: spec.label, color: spec.color,
          pos: { x, z }, state: role === 'coordinator' ? 'coordinating' : 'idle',
          path: [], target: null, targetKind: null, targetId: null, routeVersion: -1,
          taskId: null, attempts: 0, failed: false, silent: false, failedAt: null, recoverAt: null,
          lastSeen: 0, heartbeatTimer: 0, speed: spec.speed,
          water: AGENT_LIMITS.waterMax, supplies: role === 'medical' ? 5 : 0,
          cargo: null, resupplyReqId: null, waitTimer: 0, busyTime: 0,
          hydrantId: null, refillWaitLogged: false, lastDecision: '', heading: 0,
          proposalsBid: 0,
        });
      }
    }
    return agents;
  }

  // ---------- logging and messaging ----------
  logEvent(kind, actor, text) {
    this.log.push({ seq: ++this.logSeq, t: round2(this.t), kind, actor, text });
  }

  publish(msg) {
    const m = { id: ++this.msgSeq, t: round2(this.t), from: msg.from, to: msg.to, type: msg.type, content: msg.content ?? {} };
    this.messagesTotal++;
    const isHeartbeat = m.type === 'status';
    if (!isHeartbeat) {
      this.controlMessages++;
      const recipients = this.recipientsOf(m.to);
      this.logEvent('message', m.from, `→ ${m.to} [${m.type}] ${JSON.stringify(m.content)}`);
      for (const r of recipients) {
        if (r.id === m.from) continue;
        const box = this.inboxes.get(r.id);
        if (box) box.push(m);
      }
    } else {
      // Heartbeats are delivered to the coordinator but not written into the text log
      for (const r of this.recipientsOf(m.to)) {
        if (r.id === m.from) continue;
        const box = this.inboxes.get(r.id);
        if (box) box.push(m);
      }
    }
    return m;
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

  buildRoute(agent, targetPos) {
    const sn = this.nearestNode(agent.pos);
    const en = this.nearestNode(targetPos);
    const np = this.nodePath(sn, en);
    if (!np) return null;
    const path = [];
    for (let i = 1; i < np.length; i++) path.push({ x: NODES[np[i]].x, z: NODES[np[i]].z });
    path.push({ x: targetPos.x, z: targetPos.z });
    return path;
  }

  setAgentTarget(agent, targetKind, targetId, targetPos, t) {
    const path = this.buildRoute(agent, targetPos);
    if (!path) {
      agent.path = [];
      return false;
    }
    agent.path = path;
    agent.target = { x: targetPos.x, z: targetPos.z };
    agent.targetKind = targetKind;
    agent.targetId = targetId;
    agent.routeVersion = this.roadVersion;
    agent.state = 'en_route';
    return true;
  }

  advance(agent, dt) {
    let remaining = agent.speed * dt;
    while (remaining > 0 && agent.path.length) {
      const p = agent.path[0];
      const dx = p.x - agent.pos.x, dz = p.z - agent.pos.z;
      const d = Math.hypot(dx, dz);
      if (d <= remaining) {
        agent.pos.x = p.x; agent.pos.z = p.z;
        agent.path.shift();
        remaining -= d;
      } else {
        agent.pos.x += (dx / d) * remaining;
        agent.pos.z += (dz / d) * remaining;
        agent.heading = Math.atan2(dx, dz);
        remaining = 0;
      }
    }
    return agent.path.length === 0;
  }

  // ---------- main loop ----------
  step(dt = 0.1) {
    if (this.finished) return;
    this.t = round2(this.t + dt);
    this.elapsed += dt;

    this.updateEnvironment(dt);
    for (const a of this.agents) {
      if (a.role === 'coordinator') this.updateCoordinator(a, dt);
      else this.updateFieldAgent(a, dt);
    }
    this.updateIncidents();
    this.maybeSnapshot();
    this.checkEnd();

    // Clear processed inboxes for robustness
  }

  // ---------- environment ----------
  updateEnvironment() {
    const t = this.t;

    // Road blocks
    while (this.roadBlockIdx < this.roadBlockSchedule.length && t >= this.roadBlockSchedule[this.roadBlockIdx]) {
      this.roadBlockIdx++;
      this.blockRandomRoad();
    }

    this.pendingSites.clear();

    // Fault injection: disable an ACTIVE agent (prefer one that is currently working/en route)
    if (this.config.fault && !this.faultTriggered && t >= this.config.fault.at) {
      const f = this.config.fault;
      const candidates = this.agents.filter((a) => a.role === f.role && !a.failed && !a.silent);
      const active = candidates.filter((a) => FIELD_BUSY_STATES.has(a.state));
      const pool = active.length ? active : t >= f.at + 25 ? candidates : [];
      if (pool.length) {
        const victim = pool[f.index % pool.length];
        this.faultTriggered = true;
        this.stats.faultInjected++;
        this.logEvent('env', 'ENV', `Fault injected: ${victim.id} (state ${victim.state}${victim.taskId ? ', task ' + victim.taskId : ''}) stopped responding`);
        this.disableAgent(victim);
      }
    }

    // Scheduled simultaneous emergencies (bursts)
    while (this.burstIdx < this.burstSchedule.length && t >= this.burstSchedule[this.burstIdx].t) {
      const burst = this.burstSchedule[this.burstIdx++];
      this.logEvent('env', 'ENV', `Simultaneous emergencies reported: ${burst.types.join(' + ')}`);
      for (const type of burst.types) this.spawnIncident(type);
    }

    // Spawn new emergencies
    if (t >= this.nextSpawnAt && t < this.config.spawnEnd) {
      this.spawnIncident();
      const mean = this.config.load === 'high' ? 3.0 : 5.5;
      const interval = Math.min(14, Math.max(1.0, -Math.log(1 - this.rng.float()) * mean + 0.5));
      this.nextSpawnAt = t + interval;
    }
  }

  blockRandomRoad() {
    const candidates = this.edges.filter((e) => !this.blocked.has(e.id));
    for (let attempt = 0; attempt < 30; attempt++) {
      const e = this.rng.pick(candidates);
      this.blocked.add(e.id);
      // check connectivity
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
      this.roadVersion++; // force agents to reconsider
    }
    return null;
  }

  spawnIncident(typeOverride) {
    const t = this.t;
    const type = typeOverride ?? this.rng.weighted([['fire', 0.42], ['rescue', 0.3], ['medical', 0.28]]);
    const free = SITES.filter((s) => !this.pendingSites.has(s.id) && !this.incidents.some((i) => i.siteId === s.id && i.status !== 'completed'));
    if (!free.length) return;
    // Prefer a site whose natural type matches, sometimes vary it
    let site = free.filter((s) => s.type === type);
    site = site.length ? this.rng.pick(site) : this.rng.pick(free);
    this.pendingSites.add(site.id);
    const severity = this.rng.weighted([[1, 0.35], [2, 0.4], [3, 0.25]]);
    const spec = INCIDENT_SPECS[type];
    const id = `${spec.prefix}-${++this.incidentCounters[spec.prefix]}`;
    const incident = {
      id, type, siteId: site.id, siteName: site.name,
      x: site.x + (this.rng.float() - 0.5) * 4, z: site.z + (this.rng.float() - 0.5) * 4,
      createdAt: t, baseSeverity: severity, severity,
      workRequired: workRequired(type, severity), workDone: 0,
      priority: severity * 10, status: 'pending', assignedTo: null, assignedAt: null,
      completedAt: null, attempts: 0, announceCount: 0, retries: 0,
      nextAnnounceAt: t, awardCount: 0,
    };
    this.publish({
      from: 'ENV', to: 'C-1', type: 'incident.new',
      content: { id, type, site: site.name, severity, priority: incident.priority },
    });
  }

  // ---------- coordinator ----------
  updateCoordinator(c, dt) {
    c.busyTime += dt;
    const t = this.t;
    const inbox = this.inboxes.get(c.id);
    const msgs = inbox.splice(0, inbox.length);

    for (const m of msgs) {
      if (m.type === 'incident.new') {
        const p = m.content;
        const spec = INCIDENT_SPECS[p.type];
        const sev = p.severity;
        // Reconstruct the incident from the environment event (environment owns the event, coordinator owns the task record)
        const site = SITES.find((s) => s.name === p.site);
        const incident = {
          id: p.id, type: p.type, siteId: site.id, siteName: p.site,
          x: site.x, z: site.z, createdAt: t, baseSeverity: sev, severity: sev,
          workRequired: workRequired(p.type, sev), workDone: 0,
          priority: sev * 10, status: 'pending', assignedTo: null, assignedAt: null,
          completedAt: null, attempts: 0, announceCount: 0, retries: 0, nextAnnounceAt: t, awardCount: 0,
        };
        // Slight position offset inside the site building footprint
        incident.x = site.x + ((this.incidentCounters[spec.prefix] % 3) - 1) * 1.5;
        incident.z = site.z + (((this.incidentCounters[spec.prefix] + 1) % 3) - 1) * 1.5;
        this.incidents.push(incident);
        this.logEvent('event', 'C-1', `New ${spec.label} at ${p.site} [${p.id}] severity ${sev}`);
      } else if (m.type === 'proposal') {
        const auction = this.auctions.get(m.content.incidentId);
        if (auction && auction.notified.includes(m.from)) {
          auction.proposals.push({ agentId: m.from, utility: m.content.utility, eta: m.content.eta });
        } else {
          this.logEvent('decision', 'C-1', `Late/invalid proposal from ${m.from} for ${m.content.incidentId} ignored`);
        }
      } else if (m.type === 'refuse') {
        const inc = this.incidents.find((i) => i.id === m.content.incidentId);
        if (m.content.reason === 'invalid_award' && inc && inc.status === 'assigned' && inc.assignedTo === m.from) {
          const a = this.agentById(m.from);
          inc.status = 'pending';
          inc.assignedTo = null;
          inc.nextAnnounceAt = t + 0.4;
          if (a) a.reservedTaskId = null;
          this.stats.invalidAssignments++;
          this.logEvent('guardrail', 'C-1', `Invalid award to ${m.from} rejected (${m.content.detail}); ${inc.id} returned to pool`);
        } else {
          this.logEvent('decision', 'C-1', `Refusal noted for ${m.content.incidentId}: ${m.content.reason}`);
        }
      } else if (m.type === 'status') {
        const a = this.agentById(m.from);
        if (a && !a.failed) a.lastSeen = t;
      } else if (m.type === 'task.complete') {
        const a = this.agentById(m.from);
        this.logEvent('task', 'C-1', `${m.content.incidentId} confirmed complete by ${m.from}${a ? '' : ''}`);
      } else if (m.type === 'task.failed') {
        const inc = this.incidents.find((i) => i.id === m.content.incidentId);
        if (inc && inc.status !== 'completed') {
          inc.status = 'pending';
          inc.assignedTo = null;
          inc.nextAnnounceAt = t + 0.4;
          inc.retries++;
          this.stats.tasksReassigned++;
          this.logEvent('task', 'C-1', `Re-planning ${inc.id} after failure report from ${m.from}: ${m.content.reason}`);
        }
      } else if (m.type === 'resupply.request') {
        const req = {
          id: `RS-${++this.resupplyReqCounter}`, agentId: m.from, resource: m.content.resource,
          amount: m.content.amount, requestedAt: t, status: 'queued', incidentId: m.content.incidentId,
        };
        this.resupplyQueue.push(req);
        this.stats.resupplyRequests++;
        this.logEvent('decision', 'C-1', `Resupply request ${req.id}: ${req.amount} ${req.resource} for ${req.agentId}`);
      } else if (m.type === 'resupply.completed') {
        this.stats.resupplyDelivered++;
        this.logEvent('task', 'C-1', `Resupply ${m.content.reqId} delivered to ${m.content.agentId}`);
      } else if (m.type === 'agent.recovered') {
        this.logEvent('recovery', 'C-1', `${m.from} is back online`);
      } else if (m.type === 'award.accepted') {
        // informational
      }
    }

    // Failure detection by heartbeat timeout
    for (const a of this.agents) {
      if (a.role === 'coordinator' || a.failed) continue;
      if (t - a.lastSeen > AGENT_LIMITS.heartbeatTimeout) {
        this.failAgent(a, 'heartbeat timeout');
        // Release its task and reinstate it
        if (a.taskId) {
          const inc = this.incidents.find((i) => i.id === a.taskId);
          if (inc && inc.status !== 'completed') {
            inc.status = 'pending';
            inc.assignedTo = null;
            inc.nextAnnounceAt = t;
            inc.retries++;
            this.stats.tasksReassigned++;
            this.logEvent('recovery', 'C-1', `Reassigning unfinished task ${inc.id} from failed ${a.id}`);
          }
          a.taskId = null;
        }
        if (a.hydrantId) { this.releaseHydrant(a); }
        if (a.role === 'logistics' && a.resupplyReq) {
          a.resupplyReq.status = 'queued';
          this.logEvent('recovery', 'C-1', `Resupply ${a.resupplyReq.id} returned to queue after logistics failure`);
          a.resupplyReq = null;
          a.cargo = null;
        }
      }
    }

    // Resolve auctions whose bidding window elapsed
    for (const [incId, auction] of [...this.auctions]) {
      if (t - auction.openedAt < AGENT_LIMITS.bidWindow) continue;
      this.auctions.delete(incId);
      const inc = this.incidents.find((i) => i.id === incId);
      if (!inc || inc.status !== 'bidding') continue;
      const valid = auction.proposals.filter((p) => {
        const a = this.agentById(p.agentId);
        return a && !a.failed && a.state === 'idle' && auction.notified.includes(p.agentId);
      });
      if (!valid.length) {
        this.stats.noBidAuctions++;
        inc.status = 'pending';
        inc.nextAnnounceAt = t + 1.0;
        this.logEvent('decision', 'C-1', `No valid proposals for ${inc.id}; will retry announcement`);
        continue;
      }
      valid.sort((x, y) => y.utility - x.utility || x.agentId.localeCompare(y.agentId));
      const win = valid[0];
      const agent = this.agentById(win.agentId);
      inc.status = 'assigned';
      inc.assignedTo = agent.id;
      inc.awardCount++;
      if (inc.assignedAt == null) inc.assignedAt = t;
      this.publish({ from: 'C-1', to: agent.id, type: 'award', content: { incidentId: inc.id, utility: round1(win.utility) } });
      this.logEvent('decision', 'C-1', `Award ${inc.id} (${inc.type}, priority ${inc.priority.toFixed(1)}) to ${agent.id}; bids: ${valid.map((v) => `${v.agentId}:${v.utility.toFixed(1)}`).join(', ')}`);
    }

    // Announce pending incidents (highest priority first)
    const pending = this.incidents.filter((i) => i.status === 'pending' && t >= i.nextAnnounceAt);
    pending.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
    for (const inc of pending) {
      if (this.auctions.has(inc.id)) continue;
      this.announce(inc);
    }

    // Dispatch resupply to idle logistics agent
    this.dispatchResupply();
  }

  announce(inc) {
    const t = this.t;
    const spec = INCIDENT_SPECS[inc.type];
    const eligible = this.agents.filter((a) => a.role === spec.role && !a.failed && a.state === 'idle');
    inc.announceCount++;
    if (!eligible.length) {
      inc.status = 'pending';
      inc.nextAnnounceAt = t + 1.0;
      if (!inc.deferredLoggedAt || t - inc.deferredLoggedAt > 4) {
        inc.deferredLoggedAt = t;
        this.logEvent('decision', 'C-1', `${inc.id} pending: no idle ${spec.label} unit available`);
      }
      return;
    }
    inc.status = 'bidding';
    const auction = { incidentId: inc.id, openedAt: t, proposals: [], notified: eligible.map((a) => a.id) };
    this.auctions.set(inc.id, auction);
    for (const a of eligible) {
      this.publish({
        from: 'C-1', to: a.id, type: 'cfp',
        content: {
          incidentId: inc.id, type: inc.type, site: inc.siteName,
          priority: round1(inc.priority), workRemaining: Math.ceil(inc.workRequired - inc.workDone),
          pos: { x: round1(inc.x), z: round1(inc.z) },
        },
      });
    }
    this.logEvent('decision', 'C-1', `CFP ${inc.id} priority ${inc.priority.toFixed(1)} → ${eligible.map((a) => a.id).join(', ')}`);
  }

  dispatchResupply() {
    const logistics = this.agents.find((a) => a.role === 'logistics');
    if (!logistics || logistics.failed || logistics.state !== 'idle') return;
    const req = this.resupplyQueue.find((r) => r.status === 'queued');
    if (!req) return;
    const requester = this.agentById(req.agentId);
    if (!requester || requester.failed) { req.status = 'cancelled'; return; }
    req.status = 'assigned';
    req.assignedAt = this.t;
    logistics.resupplyReq = req;
    logistics.cargo = null;
    const depot = facility('LOGISTICS');
    const ok = this.setAgentTarget(logistics, 'depot', 'LOGISTICS', depot, this.t);
    if (!ok) { req.status = 'queued'; logistics.resupplyReq = null; return; }
    logistics.state = 'restocking';
    this.logEvent('decision', 'C-1', `Dispatch ${req.id}: logistics to depot then deliver ${req.amount} ${req.resource} to ${req.agentId}`);
  }

  // Simulate a crash: the agent stops acting and stops sending heartbeats.
  // The coordinator only notices after the heartbeat timeout (guardrail + detection).
  disableAgent(agent) {
    if (agent.failed || agent.silent) return;
    agent.silent = true;
    agent.state = 'disabled';
    agent.recoverAt = this.t + this.config.repairDelay;
    agent.path = [];
    this.logEvent('env', 'ENV', `${agent.id} went silent (no heartbeat)`);
  }

  failAgent(agent, reason) {
    if (agent.failed) return;
    agent.failed = true;
    agent.silent = false;
    agent.failedAt = this.t;
    if (agent.recoverAt == null) agent.recoverAt = this.t + this.config.repairDelay;
    agent.state = 'failed';
    agent.path = [];
    agent.proposalsBid = 0;
    this.stats.failuresDetected++;
    this.logEvent('failure', 'C-1', `Agent failure detected: ${agent.id} (${reason})`);
    this.publish({ from: 'C-1', to: 'all', type: 'agent.failed', content: { agentId: agent.id, reason } });
  }

  repairAgent(agent) {
    if (!agent || (!agent.failed && !agent.silent)) return;
    agent.failed = false;
    agent.silent = false;
    agent.failedAt = null;
    agent.recoverAt = null;
    agent.state = 'idle';
    agent.lastSeen = this.t;
    agent.heartbeatTimer = 0;
    agent.taskId = null;
    this.logEvent('recovery', 'ENV', `${agent.id} repaired and back in service`);
    this.publish({ from: agent.id, to: 'C-1', type: 'agent.recovered', content: { agentId: agent.id } });
  }

  injectFailure(agentId) {
    const a = this.agentById(agentId);
    if (!a || a.role === 'coordinator' || a.failed || a.silent) return;
    this.logEvent('env', 'UI', `Manual disable requested for ${agentId}`);
    this.disableAgent(a);
  }

  // ---------- field agents ----------
  updateFieldAgent(agent, dt) {
    const t = this.t;

    if (agent.silent) {
      // Crashed: no action, no heartbeat. Coordinator will detect the timeout.
      agent.path = [];
      const boxS = this.inboxes.get(agent.id);
      boxS.length = 0;
      return;
    }

    if (agent.failed) {
      if (agent.recoverAt != null && t >= agent.recoverAt) this.repairAgent(agent);
      agent.path = [];
      // Failed agents do not read mail: drop pending messages
      const box = this.inboxes.get(agent.id);
      box.length = 0;
      return;
    }

    if (FIELD_BUSY_STATES.has(agent.state)) agent.busyTime += dt;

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
            agent.waitTimer = 0;
            if (agent.taskId) this.logEvent('decision', agent.id, `Resuming ${agent.taskId} after resupply`);
          }
          break;
        }
        case 'agent.failed': break;
        case 'road.blocked': break;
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
      if (!inc || inc.status !== 'bidding') continue;
      const spec = INCIDENT_SPECS[inc.type];
      if (agent.state !== 'idle') { declines.push([inc, 'agent busy']); continue; }
      if (agent.capability !== spec.capability) { declines.push([inc, 'capability mismatch']); continue; }
      const u = this.evaluateUtility(agent, inc);
      if (!u.ok) { declines.push([inc, u.reason]); continue; }
      options.push({ inc, utility: u.value });
    }
    if (options.length) {
      options.sort((a, b) => b.utility - a.utility || a.inc.id.localeCompare(b.inc.id));
      const best = options[0];
      agent.proposalsBid++;
      agent.lastDecision = `bid ${best.inc.id}`;
      const dist = Math.hypot(agent.pos.x - best.inc.x, agent.pos.z - best.inc.z);
      this.publish({
        from: agent.id, to: 'C-1', type: 'proposal',
        content: { incidentId: best.inc.id, utility: round1(best.utility), eta: round1(dist / agent.speed) },
      });
      this.logEvent('decision', agent.id, `Bid on ${best.inc.id} with utility ${best.utility.toFixed(1)}`);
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

  evaluateUtility(agent, inc) {
    const dist = Math.hypot(agent.pos.x - inc.x, agent.pos.z - inc.z);
    const remaining = inc.workRequired - inc.workDone;
    const need = resourceRequired(inc.type, remaining);
    let penalty = 0;
    if (inc.type === 'fire') {
      if (agent.water < 12) return { ok: false, reason: 'insufficient water' };
      penalty = Math.max(0, need - agent.water) * 0.12;
    } else if (inc.type === 'medical') {
      if (agent.supplies < 1) return { ok: false, reason: 'insufficient medical supplies' };
      penalty = Math.max(0, need - agent.supplies) * 1.2;
    }
    const value = inc.priority * 1.6 - dist * 0.22 - penalty;
    return { ok: true, value };
  }

  onAward(agent, m) {
    const inc = this.incidents.find((i) => i.id === m.content.incidentId);
    if (!inc) return;
    const valid = !agent.failed && agent.state === 'idle' && !agent.taskId && inc.status === 'assigned' && inc.assignedTo === agent.id;
    if (!valid) {
      this.publish({
        from: agent.id, to: 'C-1', type: 'refuse',
        content: { incidentId: inc.id, reason: 'invalid_award', detail: agent.failed ? 'agent failed' : agent.state !== 'idle' ? `agent state ${agent.state}` : 'stale award' },
      });
      return;
    }
    agent.taskId = inc.id;
    agent.attempts = 0;
    agent.lastDecision = `accept ${inc.id}`;
    const ok = this.setAgentTarget(agent, 'incident', inc.id, { x: inc.x, z: inc.z }, this.t);
    if (!ok) {
      agent.taskId = null;
      this.publish({ from: agent.id, to: 'C-1', type: 'refuse', content: { incidentId: inc.id, reason: 'invalid_award', detail: 'no route' } });
      return;
    }
    this.publish({ from: agent.id, to: 'C-1', type: 'award.accepted', content: { incidentId: inc.id } });
    this.logEvent('task', agent.id, `Accept ${inc.id} (${inc.type} at ${inc.siteName}); en route`);
  }

  idleBehavior(agent) {
    if (agent.taskId) {
      // Has an unfinished task but is idle at a facility after refill → go back
      const inc = this.incidents.find((i) => i.id === agent.taskId);
      if (inc && inc.status !== 'completed') {
        if (this.setAgentTarget(agent, 'incident', inc.id, { x: inc.x, z: inc.z }, this.t)) {
          this.logEvent('decision', agent.id, `Returning to unfinished task ${inc.id}`);
          return;
        }
      }
      agent.taskId = null;
    }
    // Proactive self-maintenance (autonomous decision)
    if (agent.role === 'firefighter' && agent.water < AGENT_LIMITS.lowWaterThreshold) {
      const hyd = this.nearestHydrant(agent);
      if (this.setAgentTarget(agent, 'hydrant', hyd.id, hyd, this.t)) {
        this.logEvent('decision', agent.id, `Water low (${round1(agent.water)}); going to ${hyd.id} to refill`);
      }
      return;
    }
    if (agent.role === 'medical' && agent.supplies < AGENT_LIMITS.lowSuppliesThreshold) {
      const depot = facility('MEDDEPOT');
      if (this.setAgentTarget(agent, 'meddepot', 'MEDDEPOT', depot, this.t)) {
        agent.state = 'restocking';
        this.logEvent('decision', agent.id, `Supplies low (${round1(agent.supplies)}); going to Medical Store to restock`);
      }
      return;
    }
  }

  nearestHydrant(agent) {
    const hydrants = FACILITIES.filter((f) => f.kind === 'hydrant');
    let best = hydrants[0], bestScore = Infinity;
    for (const h of hydrants) {
      const d = Math.hypot(h.x - agent.pos.x, h.z - agent.pos.z);
      const wait = this.hydrantLocks.has(h.id) && this.hydrantLocks.get(h.id) !== agent.id ? 25 : 0;
      if (d + wait < bestScore) { bestScore = d + wait; best = h; }
    }
    return best;
  }

  enRouteBehavior(agent, dt) {
    // Environmental change: roads may be blocked → replan
    if (agent.routeVersion !== this.roadVersion) {
      const target = agent.target;
      const kind = agent.targetKind, id = agent.targetId;
      if (target) {
        const ok = this.setAgentTarget(agent, kind, id, target, this.t);
        if (ok) {
          agent.state = kind === 'depot' || kind === 'meddepot' ? 'restocking' : 'en_route';
          this.stats.replans++;
          this.logEvent('adaptation', agent.id, `Route to ${kind}:${id} replanned after road block`);
        } else {
          // No route at all: fall back
          if (kind === 'incident' && agent.taskId) {
            const inc = this.incidents.find((i) => i.id === agent.taskId);
            this.logEvent('failure', agent.id, `No route to ${inc ? inc.id : id}; reporting failure`);
            agent.taskId = null;
            agent.state = 'idle';
            this.publish({ from: agent.id, to: 'C-1', type: 'task.failed', content: { incidentId: inc ? inc.id : id, reason: 'no route' } });
          } else {
            agent.state = 'idle';
            agent.path = [];
          }
          return;
        }
      }
    }
    const arrived = this.advance(agent, dt);
    if (!arrived) return;
    if (agent.targetKind === 'incident') {
      const inc = this.incidents.find((i) => i.id === agent.taskId);
      if (!inc || inc.status === 'completed') { agent.taskId = null; agent.state = 'idle'; return; }
      agent.state = 'working';
      agent.lastDecision = `work ${inc.id}`;
      this.logEvent('task', agent.id, `Arrived on scene at ${inc.siteName}; started work on ${inc.id}`);
    } else if (agent.targetKind === 'hydrant') {
      const hyd = facility(agent.targetId);
      const holder = this.hydrantLocks.get(hyd.id);
      if (!holder || holder === agent.id) {
        this.hydrantLocks.set(hyd.id, agent.id);
        agent.hydrantId = hyd.id;
        agent.state = 'refilling';
        this.logEvent('decision', agent.id, `Refilling water at ${hyd.id}`);
      } else {
        agent.state = 'refill_wait';
        agent.refillWaitLogged = false;
        this.logEvent('conflict', agent.id, `${hyd.id} busy (held by ${holder}); waiting for refill slot`);
      }
    } else if (agent.targetKind === 'meddepot') {
      agent.state = 'restocking';
    } else if (agent.targetKind === 'resupply') {
      this.completeResupplyDelivery(agent);
    } else if (agent.targetKind === 'depot') {
      // arrived at depot (handled in restocking)
    }
  }

  workingBehavior(agent, dt) {
    if (agent.taskId == null) { agent.state = 'idle'; return; }
    const inc = this.incidents.find((i) => i.id === agent.taskId);
    if (!inc || inc.status === 'completed') { agent.taskId = null; agent.state = 'idle'; return; }
    const spec = INCIDENT_SPECS[inc.type];

    // Resource check → request resupply or self-service
    if (spec.resource === 'water' && agent.water <= 0.3) { this.requestResupply(agent, inc, 'water'); return; }
    if (spec.resource === 'supplies' && agent.supplies < 0.15) { this.requestResupply(agent, inc, 'supplies'); return; }

    // Action failure (stochastic with seeded RNG)
    if (this.actionRng.float() < 0.0035) {
      this.stats.actionFailures++;
      agent.attempts++;
      const setback = Math.min(inc.workDone, inc.workRequired * 0.15);
      inc.workDone -= setback;
      this.logEvent('failure', agent.id, `Action failed on ${inc.id} (attempt ${agent.attempts}); progress set back ${round1(setback)}`);
      if (agent.attempts > AGENT_LIMITS.maxActionAttempts) {
        this.stats.abandonedTasks++;
        inc.status = 'pending';
        inc.assignedTo = null;
        inc.nextAnnounceAt = this.t;
        const failedId = inc.id;
        agent.taskId = null;
        agent.state = 'idle';
        this.publish({ from: agent.id, to: 'C-1', type: 'task.failed', content: { incidentId: failedId, reason: 'retry limit reached' } });
        this.logEvent('adaptation', agent.id, `Retry limit reached; abandoning ${failedId} for reassignment`);
      } else {
        this.logEvent('adaptation', agent.id, `Retrying ${inc.id}`);
      }
      return;
    }

    // Do work
    const remaining = inc.workRequired - inc.workDone;
    const progress = Math.min(remaining, spec.workRate * dt);
    inc.workDone += progress;
    if (spec.resource === 'water') agent.water = Math.max(0, agent.water - spec.resourcePerWork * progress);
    if (spec.resource === 'supplies') agent.supplies = Math.max(0, agent.supplies - spec.resourcePerWork * progress);

    if (inc.workDone >= inc.workRequired - 1e-6) {
      inc.status = 'completed';
      inc.completedAt = this.t;
      inc.assignedTo = agent.id;
      const doneId = inc.id;
      agent.taskId = null;
      agent.attempts = 0;
      agent.state = 'idle';
      this.publish({ from: agent.id, to: 'C-1', type: 'task.complete', content: { incidentId: doneId } });
      this.logEvent('task', agent.id, `Completed ${doneId} at ${inc.siteName}`);
    }
  }

  requestResupply(agent, inc, resource) {
    const remaining = inc.workRequired - inc.workDone;
    const need = Math.max(1, resourceRequired(inc.type, remaining) - Math.floor(resource === 'water' ? agent.water : agent.supplies));
    const amount = resource === 'water' ? Math.min(AGENT_LIMITS.logisticsWater, need) : Math.min(AGENT_LIMITS.logisticsSupplies, need);
    agent.resupplyReqId = null;
    agent.state = 'waiting_resupply';
    agent.waitTimer = 0;
    this.logEvent('decision', agent.id, `Out of ${resource} on ${inc.id}; requesting ${amount} ${resource} from logistics`);
    this.publish({ from: agent.id, to: 'C-1', type: 'resupply.request', content: { resource, amount, incidentId: inc.id } });
  }

  waitResupplyBehavior(agent, dt) {
    agent.waitTimer += dt;
    if (agent.waitTimer > AGENT_LIMITS.resupplyWaitTimeout) {
      // Adaptation: fall back to self-service
      const inc = agent.taskId ? this.incidents.find((i) => i.id === agent.taskId) : null;
      if (agent.role === 'firefighter') {
        const hyd = this.nearestHydrant(agent);
        this.logEvent('adaptation', agent.id, `Resupply timed out; falling back to self-refill at ${hyd.id}`);
        if (this.setAgentTarget(agent, 'hydrant', hyd.id, hyd, this.t)) agent.state = 'en_route';
        else this.logEvent('failure', agent.id, 'No route to hydrant');
      } else if (agent.role === 'medical') {
        const depot = facility('MEDDEPOT');
        this.logEvent('adaptation', agent.id, 'Resupply timed out; falling back to Medical Store restock');
        if (this.setAgentTarget(agent, 'meddepot', 'MEDDEPOT', depot, this.t)) agent.state = 'restocking';
      } else {
        agent.state = inc ? 'working' : 'idle';
      }
    }
  }

  refillingBehavior(agent, dt) {
    const hyd = facility(agent.hydrantId);
    agent.water = Math.min(AGENT_LIMITS.waterMax, agent.water + AGENT_LIMITS.refillRate * dt);
    if (agent.water >= AGENT_LIMITS.waterMax - 0.01) {
      this.releaseHydrant(agent);
      this.logEvent('decision', agent.id, `Tank full at ${hyd.id}`);
      if (agent.taskId) {
        const inc = this.incidents.find((i) => i.id === agent.taskId);
        if (inc && inc.status !== 'completed') {
          if (this.setAgentTarget(agent, 'incident', inc.id, { x: inc.x, z: inc.z }, this.t)) {
            this.logEvent('decision', agent.id, `Back to task ${inc.id} with full tank`);
            return;
          }
        }
        agent.taskId = null;
      }
      agent.state = 'idle';
    }
  }

  refillWaitBehavior(agent) {
    const hyd = facility(agent.hydrantId || (agent.targetKind === 'hydrant' ? agent.targetId : 'HYD1'));
    const target = agent.hydrantId ? hyd : facility(agent.targetId || 'HYD1');
    const holder = this.hydrantLocks.get(target.id);
    if (!holder || holder === agent.id) {
      this.hydrantLocks.set(target.id, agent.id);
      agent.hydrantId = target.id;
      agent.state = 'refilling';
      agent.refillWaitLogged = true;
      this.stats.conflictsResolved++;
      this.logEvent('conflict', agent.id, `Refill slot at ${target.id} granted; resource conflict resolved`);
    }
  }

  releaseHydrant(agent) {
    if (agent.hydrantId && this.hydrantLocks.get(agent.hydrantId) === agent.id) {
      this.hydrantLocks.delete(agent.hydrantId);
    }
    agent.hydrantId = null;
  }

  restockingBehavior(agent, dt) {
    if (agent.role === 'logistics') {
      // Replan if a road was blocked while heading to the depot
      if (agent.routeVersion !== this.roadVersion && agent.targetKind === 'depot' && agent.target) {
        if (this.setAgentTarget(agent, 'depot', 'LOGISTICS', agent.target, this.t)) {
          agent.state = 'restocking';
          this.stats.replans++;
          this.logEvent('adaptation', agent.id, 'Route to Supply Depot replanned after road block');
        }
      }
      // Move to depot; when arrived, load cargo and head to requester
      if (agent.path.length) {
        const arrived = this.advance(agent, dt);
        if (!arrived) return;
      }
      const req = agent.resupplyReq;
      if (!req) { agent.state = 'idle'; return; }
      const requester = this.agentById(req.agentId);
      if (!requester || requester.failed) {
        req.status = 'cancelled';
        agent.resupplyReq = null;
        agent.state = 'idle';
        this.logEvent('failure', agent.id, `Requester ${req.agentId} unavailable; ${req.id} cancelled`);
        return;
      }
      const cap = req.resource === 'water' ? AGENT_LIMITS.logisticsWater : AGENT_LIMITS.logisticsSupplies;
      const amount = Math.min(cap, req.amount);
      agent.cargo = { resource: req.resource, amount };
      this.logEvent('decision', agent.id, `Loaded ${amount} ${req.resource} at Supply Depot for ${requester.id}`);
      if (this.setAgentTarget(agent, 'resupply', requester.id, requester.pos, this.t)) {
        // follow moving requester: target updates while en route
        this.logEvent('task', agent.id, `Delivering ${req.id} to ${requester.id}`);
      } else {
        agent.cargo = null;
        agent.resupplyReq = null;
        req.status = 'queued';
        agent.state = 'idle';
      }
      return;
    }
    // Medical agent restocking at Medical Store
    if (agent.routeVersion !== this.roadVersion && agent.targetKind === 'meddepot' && agent.target) {
      if (this.setAgentTarget(agent, 'meddepot', 'MEDDEPOT', agent.target, this.t)) {
        agent.state = 'restocking';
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
    this.logEvent('decision', agent.id, `Restocked medical supplies to ${agent.supplies}`);
    if (agent.taskId) {
      const inc = this.incidents.find((i) => i.id === agent.taskId);
      if (inc && inc.status !== 'completed' && this.setAgentTarget(agent, 'incident', inc.id, { x: inc.x, z: inc.z }, this.t)) {
        this.logEvent('decision', agent.id, `Back to task ${inc.id} after restock`);
        return;
      }
      agent.taskId = null;
    }
    agent.state = 'idle';
  }

  completeResupplyDelivery(logistics) {
    const req = logistics.resupplyReq;
    if (!req) { logistics.state = 'idle'; return; }
    const requester = this.agentById(req.agentId);
    if (requester && !requester.failed) {
      // Deliver directly through a structured message
      const box = this.inboxes.get(requester.id);
      // requester processes this on its next tick
      this.publish({ from: logistics.id, to: requester.id, type: 'resupply.delivered', content: { reqId: req.id, resource: req.resource, amount: logistics.cargo.amount } });
      // Note: publish() also logs; delivery to requester is handled in its inbox
      void box;
    }
    req.status = 'delivered';
    logistics.cargo = null;
    logistics.resupplyReq = null;
    logistics.state = 'idle';
    this.publish({ from: logistics.id, to: 'C-1', type: 'resupply.completed', content: { reqId: req.id, agentId: req.agentId } });
    this.logEvent('task', logistics.id, `Delivered ${req.id} to ${req.agentId}`);
  }

  // ---------- incidents ----------
  updateIncidents() {
    const t = this.t;
    for (const inc of this.incidents) {
      if (inc.status === 'completed') continue;
      const age = t - inc.createdAt;
      inc.priority = inc.severity * 10 + Math.min(20, age * 0.5);
      // Escalation: unresolved emergencies grow in severity
      const newSeverity = Math.min(3, inc.baseSeverity + Math.floor(age / 45));
      if (newSeverity > inc.severity) {
        inc.severity = newSeverity;
        inc.workRequired = workRequired(inc.type, newSeverity);
        this.stats.escalations++;
        this.logEvent('event', 'ENV', `${inc.id} escalated to severity ${newSeverity} after ${Math.round(age)}s unresolved`);
      }
    }
  }

  // ---------- metrics ----------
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

    const field = this.agents.filter((a) => a.role !== 'coordinator');
    const elapsed = Math.max(this.elapsed, 0.001);
    const busy = field.reduce((s, a) => s + a.busyTime, 0);
    const utilization = field.length ? (busy / (elapsed * field.length)) * 100 : 0;
    const utilizationByAgent = {};
    for (const a of field) utilizationByAgent[a.id] = round1((a.busyTime / elapsed) * 100);
    const utilizationByRole = {};
    for (const role of ['firefighter', 'rescue', 'medical', 'logistics']) {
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
      completionRate: created ? round1((completed / created) * 100) : 0,
      avgResponseTime: round2(avgResponseTime),
      avgCompletionTime: round2(avgCompletionTime),
      respondedCount: responded.length,
      messagesTotal: this.messagesTotal,
      controlMessages: this.controlMessages,
      utilization: round1(utilization),
      utilizationByAgent,
      utilizationByRole,
      failuresDetected: this.stats.failuresDetected,
      tasksReassigned: this.stats.tasksReassigned,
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
      outcome: this.outcome ?? (this.t === 0 ? 'ready' : 'running'),
      population: this.config.population,
      load: this.config.load,
      seed: this.config.seed,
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
    if (this.t >= this.config.spawnEnd && !unresolved && this.auctions.size === 0) {
      this.finished = true;
      this.outcome = 'completed';
      this.logEvent('system', 'ENV', `All emergencies resolved at t=${this.t}s`);
    } else if (this.t >= this.config.maxTime) {
      this.finished = true;
      this.outcome = 'timeout';
      this.logEvent('system', 'ENV', `Run ended at time limit t=${this.t}s with ${this.incidents.filter((i) => i.status !== 'completed').length} unresolved`);
    }
  }

  runHeadless(dt = 0.1) {
    while (!this.finished) this.step(dt);
    return this.computeMetrics();
  }
}
