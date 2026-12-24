// UI controller: wires Simulation, Three.js SceneView, command-center panels,
// human-readable communication feed, inspector, history and experiments.
import { Simulation, PRIORITY_NAME } from './sim/engine.js';
import { EXPERIMENT_CONFIGS, ROLE_SPECS, INCIDENT_SPECS, SEEDS, configKeyFor, SITES as SITES_LIST, FACILITIES as FACILITY_LIST } from './sim/config.js';
import { runTrial, summarize } from './sim/experiments.js';
import { SceneView } from './scene.js';
import recordedExperiments from '../results/experiment-results.json';

const $ = (id) => document.getElementById(id);
const STORAGE_KEY = 'aide3313-runs-v2';
const RECORDED = recordedExperiments;

const el = {
  start: $('btn-start'), pause: $('btn-pause'), resume: $('btn-resume'), reset: $('btn-reset'),
  speed: $('sel-speed'), pop: $('sel-pop'), load: $('sel-load'), fault: $('chk-fault'), seed: $('inp-seed'),
  statusPill: $('status-pill'), statusText: $('status-text'), time: $('hud-time'),   hudAgents: $('hud-agents'), hudIncidents: $('hud-incidents'),
  gmMoney: $('gm-money-val'), gmExt: $('gm-ext'), gmDest: $('gm-dest'),
  runProgress: $('run-progress'),
  metrics: $('metrics'), chart: $('chart'), agentList: $('agent-list'), agentCount: $('agent-count'),
  incidentList: $('incident-list'), incCount: $('inc-count'),
  historyBody: document.querySelector('#history-table tbody'), historyNote: $('history-note'),
  trials: $('btn-trials'), log: $('log'), logFilter: $('sel-logfilter'), logCount: $('log-count'), exportLog: $('btn-export-log'),
  selCard: $('selection-card'), selTitle: $('selection-title'), selBody: $('selection-body'), selActions: $('sel-actions'),
  disable: $('btn-disable'), repair: $('btn-repair'), clearSel: $('btn-clear-sel'), focus: $('btn-focus'),
  newIncident: $('btn-new-incident'), blockRoad: $('btn-block-road'), failAgent: $('btn-fail-agent'),
  viewBtns: document.querySelectorAll('.view-btn'),
  bpComms: $('bp-comms'), bpTimeline: $('bp-timeline'), bpTasks: $('bp-tasks'), bpCount: $('bp-count'),
  expBtn: $('btn-experiments'), expModal: $('experiments-modal'), expBody: $('exp-body'), expClose: $('btn-close-exp'),
  expCsv: $('btn-export-csv'), expJson: $('btn-export-json'),
};

let sim = null;
let running = false;
let paused = false;
let speed = 1;
let selectedAgentId = null;
let selectedIncidentId = null;
let history = loadHistory();
let lastUiAt = 0;
let activeTab = 'log';
let bottomTab = 'comms';
let lastLogSeq = -1;
let lastCommId = -1;
let lastLogRenderKey = '';
let expBusy = false;

const scene = new SceneView($('scene-root'), {
  onSelect: (id) => selectAgent(id),
  onSelectIncident: (id) => selectIncident(id),
});
window.__sceneView = scene; // debug handle

// ---------- formatting helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (v, d = 1) => (typeof v === 'number' ? v.toFixed(d) : String(v ?? '—'));
const shortName = (simRef, id) => {
  if (!simRef) return id;
  if (id === 'ENV') return 'City sensors';
  if (id === 'TRUCK-1') return 'Supply truck';
  const a = simRef.agentById(id);
  if (!a) return id;
  return a.role === 'coordinator' ? 'Coordinator' : a.name;
};
const destName = (simRef, to) => {
  if (to === 'all') return 'All units';
  if (to.startsWith('role:')) return `${ROLE_SPECS[to.slice(5)]?.label ?? to} team`;
  return shortName(simRef, to);
};
const KIND_LABEL = {
  env: 'Environment', decision: 'Decision', task: 'Task', failure: 'Failure', recovery: 'Recovery',
  conflict: 'Conflict', adaptation: 'Adaptation', support: 'Support', guardrail: 'Guardrail',
  event: 'Emergency', system: 'System', message: 'Message',
};
function describeLocation(pos) {
  let best = null, bestD = Infinity;
  for (const s of [...SITES_LIST, ...FACILITY_LIST]) {
    const d = Math.hypot(s.x - pos.x, s.z - pos.z);
    if (d < bestD) { bestD = d; best = s; }
  }
  if (!best) return 'City';
  if (bestD < 7) return `at ${best.name}`;
  if (bestD < 20) return `near ${best.name}`;
  return 'moving through the city';
}

// ---------- history storage ----------
function loadHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}
function saveHistory() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(history.slice(-400))); } catch { /* storage full */ }
}
function currentConfigKey() {
  return sim ? configKeyFor(sim.config.population, sim.config.load, sim.config.fault) : 'baseline';
}

// ---------- tabs ----------
function activateTab(name) {
  activeTab = name;
  document.querySelectorAll('#right-panel .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('#right-panel .tab-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === name));
  lastLogSeq = -1;
  lastLogRenderKey = '';
  updateUI();
}
document.querySelectorAll('#right-panel .tab').forEach((b) => b.addEventListener('click', () => activateTab(b.dataset.tab)));

function activateBottomTab(name) {
  bottomTab = name;
  document.querySelectorAll('#bottom-panel .tab').forEach((b) => b.classList.toggle('active', b.dataset.btab === name));
  for (const p of ['comms', 'timeline', 'tasks']) $(`bp-${p}`).classList.toggle('active', p === name);
  lastLogSeq = -1;
  lastCommId = -1;
  updateUI();
}
document.querySelectorAll('#bottom-panel .tab').forEach((b) => b.addEventListener('click', () => activateBottomTab(b.dataset.btab)));

// ---------- configuration ----------
function currentConfig() {
  return {
    population: Number(el.pop.value),
    load: el.load.value,
    fault: el.fault.checked ? { ...EXPERIMENT_CONFIGS.failure.fault } : null,
    seed: Math.max(1, Math.floor(Number(el.seed.value) || 101)),
  };
}
function newSim(opts = {}) {
  sim = new Simulation(currentConfig());
  window.__sim = sim; // debug handle
  selectedAgentId = null;
  selectedIncidentId = null;
  scene.setSelected(null);
  scene.setSelectedIncident(null);
  scene.resetFX();
  lastLogSeq = -1;
  lastLogRenderKey = '';
  lastCommId = -1;
  if (!opts.keepView) { setActiveView('overview'); scene.setView('overview'); }
  setStatus('Ready', 'ready');
  updateUI();
}
function setStatus(text, state) {
  el.statusText.textContent = text;
  el.statusPill.dataset.state = state;
}
function syncButtons() {
  const dead = sim && sim.finished;
  el.start.disabled = running || dead;
  el.pause.disabled = !running || paused || dead;
  el.resume.disabled = !paused || dead;
  el.reset.disabled = !sim;
  const lock = running;
  el.pop.disabled = lock;
  el.load.disabled = lock;
  el.fault.disabled = lock;
  el.seed.disabled = lock;
  el.newIncident.disabled = !sim || dead;
  el.blockRoad.disabled = !sim || dead;
  el.failAgent.disabled = !sim || dead;
}

// ---------- controls ----------
el.start.addEventListener('click', () => {
  if (!sim) newSim();
  if (sim.finished) return;
  running = true;
  paused = false;
  setStatus('Running', 'running');
  syncButtons();
});
el.pause.addEventListener('click', () => {
  if (!running || paused) return;
  paused = true;
  setStatus('Paused', 'paused');
  syncButtons();
});
el.resume.addEventListener('click', () => {
  if (!paused) return;
  paused = false;
  setStatus('Running', 'running');
  syncButtons();
});
el.reset.addEventListener('click', () => {
  running = false;
  paused = false;
  newSim();
  syncButtons();
});
el.speed.addEventListener('change', () => { speed = Number(el.speed.value) || 1; });
for (const node of [el.pop, el.load, el.fault, el.seed]) {
  node.addEventListener('change', () => {
    if (running) return;
    newSim();
    syncButtons();
  });
}
el.logFilter.addEventListener('change', () => { lastLogSeq = -1; updateLog(); });

// Let a paused/ready scenario react right away to a manual field control.
function nudge(steps = 6) {
  if (!sim || sim.finished) return;
  if (!running || paused) {
    for (let i = 0; i < steps && !sim.finished; i++) sim.step(0.1);
  }
}
el.newIncident.addEventListener('click', () => {
  if (!sim || sim.finished) return;
  const id = sim.spawnIncident();
  nudge(8);
  if (id) flashBottom(`New emergency ${id} reported by city sensors`);
  updateUI();
});
el.blockRoad.addEventListener('click', () => {
  if (!sim || sim.finished) return;
  const e = sim.blockRandomRoad();
  nudge(8);
  if (e) flashBottom(`Road blocked: ${e.name}. Units will recalculate routes`);
  updateUI();
});
el.failAgent.addEventListener('click', () => {
  if (!sim || sim.finished) return;
  const id = sim.triggerFailure();
  nudge(45);
  if (id) flashBottom(`${shortName(sim, id)} stopped responding. Watch the coordinator detect and recover`);
  updateUI();
});
el.viewBtns.forEach((b) => b.addEventListener('click', () => { setActiveView(b.dataset.view); scene.setView(b.dataset.view); }));

// game HUD interactions
const gmNight = $('gm-night');
if (gmNight) gmNight.addEventListener('click', () => {
  const on = !scene.nightMode;
  scene.setNightMode(on);
  gmNight.textContent = on ? '☀️' : '🌙';
});
const gmModeBtns = document.querySelectorAll('#gm-buttons .gm-btn[data-mode]');
gmModeBtns.forEach((b) => b.addEventListener('click', () => {
  gmModeBtns.forEach((x) => x.classList.remove('active'));
  b.classList.add('active');
}));
const gmRefill = $('gm-refill');
if (gmRefill) gmRefill.addEventListener('click', () => { if (sim) { flashBottom('Water refill requested'); nudge(4); updateUI(); } });
const gmMove = $('gm-movetruck');
if (gmMove) gmMove.addEventListener('click', () => { setActiveView('street'); scene.setView('street'); });
function setActiveView(name) {
  el.viewBtns.forEach((b) => b.classList.toggle('active', b.dataset.view === name));
}

el.disable.addEventListener('click', () => {
  if (!sim || !selectedAgentId) return;
  sim.injectFailure(selectedAgentId);
  nudge(45);
  updateUI();
});
el.repair.addEventListener('click', () => {
  if (!sim || !selectedAgentId) return;
  const a = sim.agentById(selectedAgentId);
  if (a) sim.repairAgent(a);
  updateUI();
});
el.clearSel.addEventListener('click', () => {
  selectedAgentId = null;
  selectedIncidentId = null;
  scene.setSelected(null);
  scene.setSelectedIncident(null);
  updateUI();
});
el.focus.addEventListener('click', () => {
  const on = document.body.classList.toggle('focus');
  el.focus.setAttribute('aria-pressed', String(on));
  if (on) {
    selectedAgentId = null;
    selectedIncidentId = null;
    scene.setSelected(null);
    scene.setSelectedIncident(null);
  }
});

// ---------- selection ----------
function revealPanelsIfFocus() {
  if (document.body.classList.contains('focus')) {
    document.body.classList.remove('focus');
    el.focus.setAttribute('aria-pressed', 'false');
  }
}
function selectAgent(id) {
  if (!sim) return;
  const a = sim.agentById(id);
  if (!a) return;
  selectedAgentId = id;
  selectedIncidentId = null;
  scene.setSelected(id);
  scene.setSelectedIncident(null);
  revealPanelsIfFocus();
  renderSelection();
  renderAgents(sim.computeMetrics());
}
function selectIncident(id) {
  if (!sim) return;
  const inc = sim.incidents.find((i) => i.id === id);
  if (!inc) return;
  selectedIncidentId = id;
  selectedAgentId = null;
  scene.setSelected(null);
  scene.setSelectedIncident(id);
  revealPanelsIfFocus();
  renderSelection();
  renderIncidents();
}

const STATE_HELP = {
  IDLE: 'Waiting for the next call for proposals.',
  OBSERVING: 'Monitoring the city and waiting for reports.',
  PLANNING: 'Evaluating open emergencies and their priorities.',
  NEGOTIATING: 'A bid was sent; waiting for the coordinator decision.',
  ASSIGNED: 'Task awarded; preparing to move.',
  MOVING: 'Driving to the assigned location.',
  EXECUTING: 'Working on the assigned task.',
  WAITING: 'Waiting for a shared resource or resupply.',
  FAILED: 'No heartbeat. The coordinator will detect the failure.',
  RECOVERING: 'Back in service after repair.',
  COMPLETED: 'Task finished; standing by.',
};

function renderSelection() {
  if (!sim) return;
  const inc = selectedIncidentId ? sim.incidents.find((i) => i.id === selectedIncidentId) : null;
  const agent = selectedAgentId ? sim.agentById(selectedAgentId) : null;
  if (!agent && !inc) {
    el.selCard.classList.add('is-empty');
    el.selTitle.textContent = 'Nothing selected';
    el.selBody.innerHTML = '<div class="insp-empty">Click an agent or an emergency marker on the map, or a row in the lists on the left, to inspect it.</div>';
    el.selActions.style.display = 'none';
    return;
  }
  el.selCard.classList.remove('is-empty');
  el.selActions.style.display = 'flex';
  if (inc) {
    el.selActions.style.display = 'none';
    const spec = INCIDENT_SPECS[inc.type];
    const open = inc.status !== 'completed';
    const units = (inc.units || []).map((u) => `<span class="insp-tag ${sim.agentById(u)?.failed ? 'dead' : ''}">${esc(shortName(sim, u))}</span>`).join('') || '<span class="insp-tag">No unit assigned yet</span>';
    const resNeed = inc.type === 'fire' ? `Water: ${Math.ceil(inc.workRequired * spec.resourcePerWork)} units total` : inc.type === 'medical' ? `Medical supplies: ${Math.ceil(inc.workRequired * spec.resourcePerWork)} units total` : 'Rescue tools (no consumable)';
    const rescueNeed = inc.type === 'rescue' ? 'Civilians trapped — rescue team required' : inc.type === 'medical' ? 'Casualties waiting for medical care' : 'Residents at risk if the fire spreads';
    const hist = (inc.history || []).slice(-5).map((h) => `<div class="insp-line"><span class="t">${h.t.toFixed(1)}s</span>${esc(h.text)}</div>`).join('');
    el.selTitle.innerHTML = `<span class="agent-dot" style="background:${inc.type === 'fire' ? '#ff9f43' : inc.type === 'rescue' ? '#4cc9f0' : '#3ddc97'};margin-top:0"></span>${inc.id} <span class="agent-role">· ${esc(spec.label)}</span>`;
    el.selBody.innerHTML = `
      <div class="insp-grid">
        <div><span class="insp-k">Severity</span><span class="insp-v">${inc.severity} / 3</span></div>
        <div><span class="insp-k">Priority</span><span class="insp-v">${inc.priority.toFixed(1)}</span></div>
        <div><span class="insp-k">Building</span><span class="insp-v">${esc(inc.siteName)}</span></div>
        <div><span class="insp-k">Building type</span><span class="insp-v">${esc(inc.buildingType || 'building')}</span></div>
        <div><span class="insp-k">Response status</span><span class="insp-v"><span class="inc-status st-${inc.status}">${inc.status === 'bidding' ? 'negotiating' : inc.status === 'assigned' ? (open ? 'responding' : 'resolved') : inc.status}</span></span></div>
        <div><span class="insp-k">Response time</span><span class="insp-v">${inc.assignedAt != null ? `${(inc.assignedAt - inc.createdAt).toFixed(1)} s` : 'waiting'}</span></div>
        <div class="full"><span class="insp-k">Required resources</span><span class="insp-v" style="font-weight:500">${resNeed}</span></div>
        <div class="full"><span class="insp-k">Rescue requirement</span><span class="insp-v" style="font-weight:500">${rescueNeed}</span></div>
        <div class="full"><span class="insp-k">Assigned agents (${(inc.units || []).length} of ${inc.needUnits})</span><div class="insp-tags">${units}</div></div>
        <div class="full"><span class="insp-k">Progress · ${Math.round(Math.min(1, inc.workDone / inc.workRequired) * 100)}%</span><div class="mini-bar"><i style="width:${Math.min(100, (inc.workDone / inc.workRequired) * 100)}%;background:${inc.status === 'completed' ? '#3ddc97' : '#ffb020'}"></i></div></div>
      </div>
      <div class="insp-section"><div class="insp-section-title">Incident history</div>${hist || '<div class="insp-line">No entries yet</div>'}</div>`;
    return;
  }
  const a = agent;
  const color = ROLE_SPECS[a.role].color;
  const phase = a.failed || a.silent ? 'FAILED' : a.phase || 'IDLE';
  const util = a.role === 'coordinator' ? 100 : (sim.elapsed > 0 ? (a.busyTime / Math.max(sim.elapsed, 0.001)) * 100 : 0);
  let resHtml = '';
  if (a.role === 'firefighter') {
    const f = a.water / 100;
    resHtml = `<div class="full"><span class="insp-k">Water tank · ${a.water.toFixed(0)} / 100</span><div class="mini-bar"><i style="width:${f * 100}%;background:${f > 0.35 ? '#3ddc97' : f > 0.15 ? '#ffb020' : '#ff5a5a'}"></i></div></div>`;
  } else if (a.role === 'medical') {
    const f = a.supplies / 8;
    resHtml = `<div class="full"><span class="insp-k">Medical supplies · ${a.supplies.toFixed(1)} / 8</span><div class="mini-bar"><i style="width:${f * 100}%;background:${f > 0.35 ? '#3ddc97' : f > 0.15 ? '#ffb020' : '#ff5a5a'}"></i></div></div>`;
  } else if (a.role === 'rescue') {
    resHtml = `<div class="full"><span class="insp-k">Equipment · rescue kit and cutting tools ready</span></div>`;
  } else {
    resHtml = `<div class="full"><span class="insp-k">Role · coordinates ${sim.agents.length - 1} field units and the supply truck</span></div>`;
  }
  const taskInc = a.taskId ? sim.incidents.find((i) => i.id === a.taskId) : null;
  const taskLine = taskInc ? `${taskInc.id} · ${INCIDENT_SPECS[taskInc.type].label} at ${taskInc.siteName}` : (a.phase === 'NEGOTIATING' ? 'Evaluating a new announcement' : 'No active task');
  const myDecisions = (a.decisions || []).slice(-4).reverse().map((d) => `<div class="insp-line"><span class="t">${d.t.toFixed(1)}s</span>${esc(d.text)}</div>`).join('') || '<div class="insp-line">No decisions recorded yet</div>';
  const myMsgs = (sim.messages || []).filter((m) => m.type !== 'status' && (m.from === a.id || m.to === a.id)).slice(-5).reverse()
    .map((m) => `<div class="insp-line"><span class="t">${m.t.toFixed(1)}s</span><b>${esc(m.from === a.id ? 'To ' + destName(sim, m.to) : 'From ' + shortName(sim, m.from))}:</b> ${esc(m.text)}</div>`).join('') || '<div class="insp-line">No messages yet</div>';
  const myIncidents = sim.incidents.filter((i) => (i.units || []).includes(a.id) || i.assignedTo === a.id);
  const doneCount = myIncidents.filter((i) => i.status === 'completed').length;
  const avgResp = myIncidents.filter((i) => i.assignedAt != null).length
    ? myIncidents.filter((i) => i.assignedAt != null).reduce((s, i) => s + (i.assignedAt - i.createdAt), 0) / myIncidents.filter((i) => i.assignedAt != null).length : 0;
  const bids = a.proposalsBid;
  const isCoord = a.role === 'coordinator';
  el.selTitle.innerHTML = `<span class="agent-dot" style="background:${color};margin-top:0"></span>${a.id} <span class="agent-role">· ${esc(a.name)}</span>`;
  el.selBody.innerHTML = `
    <div class="insp-grid">
      <div><span class="insp-k">Current status</span><span class="insp-v"><span class="badge" data-phase="${phase}">${phase}</span></span></div>
      <div><span class="insp-k">Availability</span><span class="insp-v">${a.failed || a.silent ? 'Unavailable' : phase === 'IDLE' || phase === 'OBSERVING' ? 'Available' : 'On assignment'}</span></div>
      <div class="full"><span class="insp-k">Current assignment</span><span class="insp-v" style="font-weight:600">${esc(taskLine)}</span></div>
      ${resHtml}
      <div><span class="insp-k">Location</span><span class="insp-v">${esc(describeLocation(a.pos))}</span></div>
      <div><span class="insp-k">Utilization</span><span class="insp-v">${util.toFixed(0)}% · ${isCoord ? 'always on watch' : 'of run time busy'}</span></div>
      <div><span class="insp-k">Goals</span><span class="insp-v" style="font-weight:500">${isCoord ? 'Resolve emergencies fast, fairly and safely' : `Protect the city as ${esc(a.name)}; win suitable tasks and finish them`}</span></div>
      <div><span class="insp-k">Capability</span><span class="insp-v" style="font-weight:500">${isCoord ? 'Coordination, allocation, resupply' : `${INCIDENT_SPECS[{ firefighter: 'fire', rescue: 'rescue', medical: 'medical' }[a.role]].label} response`}</span></div>
    </div>
    <div class="insp-section"><div class="insp-section-title">Current reasoning</div><div class="insp-line">${esc(a.lastDecision ? `${a.lastDecision}` : (isCoord ? 'Monitoring the city for new reports' : 'Standing by for task announcements'))}</div></div>
    <div class="insp-section"><div class="insp-section-title">Recent decisions</div>${myDecisions}</div>
    <div class="insp-section"><div class="insp-section-title">Recent communications</div>${myMsgs}</div>
    <div class="insp-section"><div class="insp-section-title">Performance summary</div>
      <div class="insp-line">Tasks completed: <b>${doneCount}</b> · tasks involved: <b>${myIncidents.length}</b> · bids placed: <b>${bids}</b> · avg response on own incidents: <b>${avgResp.toFixed(1)} s</b></div>
      ${isCoord ? `<div class="insp-line">Decisions made: <b>${sim.log.filter((l) => l.actor === 'C-1' && l.kind === 'decision').length}</b> · messages broadcast: <b>${(sim.messages || []).filter((m) => m.from === 'C-1' && m.type !== 'status').length}</b></div>` : ''}
    </div>`;
  el.disable.disabled = isCoord || a.failed || a.silent || sim.finished;
  el.repair.disabled = isCoord || (!a.failed && !a.silent);
}

// ---------- simulation finish ----------
function onFinished() {
  if (sim && !sim._saved) {
    const m = sim.computeMetrics();
    history.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      configKey: configKeyFor(sim.config.population, sim.config.load, sim.config.fault),
      experiment: EXPERIMENT_CONFIGS[configKeyFor(sim.config.population, sim.config.load, sim.config.fault)]?.experiment ?? 'custom',
      scenario: 'Urban Fire Emergency',
      population: sim.config.population,
      load: sim.config.load,
      fault: sim.config.fault ? { ...sim.config.fault } : null,
      seed: sim.config.seed,
      metrics: m,
    });
    saveHistory();
    sim._saved = true;
    if (!el.expModal.classList.contains('hidden')) renderExperiments();
  }
  running = false;
  paused = false;
  setStatus(sim.outcome === 'completed' ? 'Complete' : 'Time limit', 'finished');
  syncButtons();
}

// ---------- left panel: metrics + emergencies + agents ----------
function renderMetrics(m) {
  const rateTone = m.completionRate >= 90 ? 'green' : m.completionRate >= 60 ? 'amber' : 'red';
  const cards = [
    { label: 'Emergencies', value: m.created, sub: `${m.completed} resolved`, tone: 'blue' },
    { label: 'Completion', value: `${fmt(m.completionRate)}%`, tone: rateTone },
    { label: 'Response', value: `${fmt(m.avgResponseTime, 2)}s`, tone: m.avgResponseTime > 10 ? 'amber' : 'green' },
    { label: 'Messages', value: m.controlMessages, tone: 'violet' },
    { label: 'Utilization', value: `${fmt(m.utilization)}%`, tone: m.utilization > 35 ? 'green' : 'amber' },
    { label: 'Failures', value: `${m.failuresDetected}<span class="slash">/</span>${m.tasksReassigned}`, tone: m.failuresDetected ? 'red' : 'green' },
  ];
  const chips = [
    ['Active', m.activeEmergencies, false],
    ['Failed tasks', m.failedTasks, m.failedTasks > 0],
    ['Recovered', m.recoveries, false],
    ['Avg completion', `${fmt(m.avgCompletionTime, 1)}s`, false],
    ['Effectiveness', `${fmt(m.responseEffectiveness, 0)}%`, false],
    ['Avg comm delay', `${fmt(m.avgCommDelay, 2)}s`, false],
    ['Water used', fmt(m.waterUsed, 0), false],
    ['Supplies used', fmt(m.suppliesUsed, 1), false],
    ['Conflicts', m.conflictsResolved, false],
    ['Reroutes', m.replans, false],
    ['Escalations', m.escalations, m.escalations > 0],
    ['Resupplies', `${m.resupplyDelivered}/${m.resupplyRequests}`, false],
    ['Support calls', m.supportRequests, false],
    ['Blocked roads', m.roadsBlocked, m.roadsBlocked > 0],
    ['Invalid awards blocked', m.invalidAssignments, false],
  ];
  el.metrics.innerHTML = cards.map((c) => `
    <div class="kpi tone-${c.tone}" title="${c.sub || ''}">
      <div class="kpi-label">${c.label}</div>
      <div class="kpi-value">${c.value}</div>
    </div>`).join('') + `
    <div class="chips show">
      ${chips.map(([label, val, alert]) => `<span class="chip ${alert ? 'alert' : ''}">${label} <b>${val}</b></span>`).join('')}
    </div>`;
}

function renderIncidents() {
  if (!sim) { el.incidentList.innerHTML = ''; return; }
  const open = sim.incidents.filter((i) => i.status !== 'completed').sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const done = sim.incidents.filter((i) => i.status === 'completed').slice(-3).reverse();
  const rows = open.concat(done);
  el.incCount.textContent = `${open.length} open · ${sim.incidents.length} total`;
  if (!rows.length) {
    el.incidentList.innerHTML = '<div class="inc-empty">No emergencies reported yet. Press Start, or add one with “+ Emergency”.</div>';
    return;
  }
  el.incidentList.innerHTML = rows.map((i) => {
    const label = INCIDENT_SPECS[i.type].label;
    const units = (i.units || []).length;
    const sub = i.status === 'completed'
      ? `Resolved in ${(i.completedAt - i.createdAt).toFixed(1)} s${units ? ` · ${i.units.map((u) => shortName(sim, u)).join(' + ')}` : ''}`
      : `Priority ${i.priority.toFixed(0)} · ${units}/${i.needUnits} unit${i.needUnits === 1 ? '' : 's'} · ${i.status === 'bidding' ? 'negotiating' : i.status === 'assigned' ? 'responding' : 'waiting for a unit'}`;
    return `<div class="inc-row ${selectedIncidentId === i.id ? 'selected' : ''} ${i.status === 'completed' ? 'done' : ''}" data-id="${i.id}">
      <div class="inc-sev s${i.severity}">${i.severity}</div>
      <div class="inc-main">
        <div class="inc-top"><b>${i.id}</b> ${label} <span class="inc-site">· ${esc(i.siteName)}</span></div>
        <div class="inc-sub">${esc(sub)}</div>
      </div>
      <div class="inc-right"><span class="inc-status st-${i.status}">${i.status === 'bidding' ? 'negotiating' : i.status === 'assigned' && i.status !== 'completed' ? 'active' : i.status}</span></div>
    </div>`;
  }).join('');
}
el.incidentList.addEventListener('click', (e) => {
  const row = e.target.closest('.inc-row');
  if (row && row.dataset.id) selectIncident(row.dataset.id);
});

function renderAgents(m) {
  if (!sim) { el.agentList.innerHTML = ''; return; }
  const active = sim.agents.filter((a) => a.role !== 'coordinator' && !a.failed && !a.silent).length;
  el.agentCount.textContent = `${active} of ${sim.agents.length} active`;
  el.agentList.innerHTML = sim.agents.map((a) => {
    const color = ROLE_SPECS[a.role].color;
    const dead = a.failed || a.silent;
    const phase = dead ? 'FAILED' : a.phase || 'IDLE';
    const util = a.role === 'coordinator' ? 100 : (m.utilizationByAgent[a.id] ?? 0);
    const sub = a.taskId ? `Task ${a.taskId}` : (a.role === 'coordinator' ? 'Monitoring city' : 'No task');
    return `<div class="agent-row ${selectedAgentId === a.id ? 'selected' : ''} ${dead ? 'dead' : ''}" data-id="${a.id}">
      <span class="agent-dot" style="background:${color};color:${color}"></span>
      <div class="agent-main">
        <div class="agent-top"><b>${a.id}</b><span class="agent-role">${esc(a.role === 'coordinator' ? 'Coordinator' : a.name)}</span><span class="badge" data-phase="${phase}">${phase}</span></div>
        <div class="agent-sub">${sub} · ${esc(a.lastDecision || 'awaiting orders')}</div>
      </div>
      <div class="agent-util"><span>${a.role === 'coordinator' ? '—' : `${util.toFixed(0)}%`}</span></div>
    </div>`;
  }).join('');
}
el.agentList.addEventListener('click', (e) => {
  const row = e.target.closest('.agent-row');
  if (row && row.dataset.id) selectAgent(row.dataset.id);
});

// ---------- right panel: history ----------
function renderHistory(m) {
  const key = currentConfigKey();
  const preset = EXPERIMENT_CONFIGS[key];
  const runs = history.filter((r) => r.configKey === key);
  const rowsDef = [
    ['completionRate', 'Completion (%)', 'higher', 1],
    ['avgResponseTime', 'Avg response (s)', 'lower', 2],
    ['avgCompletionTime', 'Avg completion (s)', 'lower', 1],
    ['controlMessages', 'Control messages', 'neutral', 1],
    ['utilization', 'Utilization (%)', 'higher', 1],
    ['avgCommDelay', 'Avg comm delay (s)', 'neutral', 2],
    ['failuresDetected', 'Failures detected', 'neutral', 1],
    ['recoveries', 'Successful recoveries', 'higher', 1],
    ['tasksReassigned', 'Tasks reassigned', 'neutral', 1],
    ['waterUsed', 'Water used', 'neutral', 0],
  ];
  el.historyBody.innerHTML = rowsDef.map(([k, label, dir, dec]) => {
    const cur = m[k] ?? 0;
    if (!runs.length) return `<tr><td>${label}</td><td><b>${fmt(cur, dec)}</b></td><td>—</td><td>—</td></tr>`;
    const avg = runs.reduce((s, r) => s + (r.metrics[k] ?? 0), 0) / runs.length;
    const delta = cur - avg;
    let cls = '';
    if (dir === 'higher' && Math.abs(delta) > 0.05) cls = delta > 0 ? 'pos' : 'neg';
    if (dir === 'lower' && Math.abs(delta) > 0.05) cls = delta < 0 ? 'pos' : 'neg';
    const sign = delta > 0 ? '+' : '';
    return `<tr><td>${label}</td><td><b>${fmt(cur, dec)}</b></td><td>${fmt(avg, dec)} (n=${runs.length})</td><td class="${cls}">${sign}${fmt(delta, dec)}</td></tr>`;
  }).join('');
  el.historyNote.innerHTML = `<b style="color:#c3cde2">${preset ? preset.label : 'Custom configuration'}</b><br>Stored runs for this configuration: ${runs.length} · total saved runs: ${history.length}. Finished runs save automatically and stay after Reset. Open <b>Experiments</b> to run repetitions or import the recorded batch.`;
}

// ---------- chart ----------
function drawChart(m) {
  const canvas = el.chart;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || 260;
  const h = canvas.clientHeight || 92;
  if (!w || !h) return;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const snaps = sim ? [...sim.snapshots, { t: m.t, created: m.created, completed: m.completed }] : [];
  const padL = 22, padR = 8, padT = 8, padB = 16;
  const xMax = Math.max(70, sim ? sim.config.spawnEnd + 15 : 70, ...snaps.map((s) => s.t));
  const yMax = Math.max(4, Math.ceil(Math.max(1, ...snaps.map((s) => s.created)) / 4) * 4);
  const X = (t) => padL + (t / xMax) * (w - padL - padR);
  const Y = (v) => padT + (1 - v / yMax) * (h - padT - padB);
  ctx.font = '8.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let i = 0; i <= 2; i++) {
    const v = (yMax / 2) * i;
    const y = Y(v);
    ctx.strokeStyle = i === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.05)';
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillStyle = '#5d6a86';
    ctx.fillText(String(v), padL - 5, y + 1);
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let i = 0; i <= 2; i++) {
    const t = (xMax / 2) * i;
    ctx.fillStyle = '#5d6a86';
    ctx.fillText(`${Math.round(t)}s`, X(t), h - 12);
  }
  const stroke = (pts, color, width, dashed) => {
    if (!pts.length) return;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round';
    ctx.setLineDash(dashed ? [4, 3] : []);
    ctx.beginPath();
    pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
    ctx.stroke();
    ctx.setLineDash([]);
  };
  if (snaps.length) {
    const ptsC = snaps.map((s) => ({ x: X(s.t), y: Y(s.completed) }));
    ctx.save();
    const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
    grad.addColorStop(0, 'rgba(61,220,151,0.26)'); grad.addColorStop(1, 'rgba(61,220,151,0)');
    ctx.beginPath();
    ctx.moveTo(ptsC[0].x, h - padB);
    ptsC.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(ptsC[ptsC.length - 1].x, h - padB);
    ctx.closePath(); ctx.fillStyle = grad; ctx.fill(); ctx.restore();
  }
  stroke(snaps.map((s) => ({ x: X(s.t), y: Y(s.created) })), '#ffb020', 1.8, false);
  stroke(snaps.map((s) => ({ x: X(s.t), y: Y(s.completed) })), '#3ddc97', 1.8, false);
  stroke(snaps.map((s) => ({ x: X(s.t), y: Y(s.created - s.completed) })), '#ff6b6b', 1.3, true);
}

// ---------- right panel: human-readable event log ----------
function updateLog() {
  if (!sim) { el.log.innerHTML = ''; return; }
  const filter = el.logFilter.value;
  const lines = sim.log.filter((l) => l.kind !== 'system' && (filter === 'all' || l.kind === filter));
  const show = lines.slice(-120);
  const lastSeq = sim.log.length ? sim.log[sim.log.length - 1].seq : 0;
  el.logCount.textContent = `${lines.length} entries`;
  if (lastSeq === lastLogSeq) return;
  lastLogSeq = lastSeq;
  el.log.innerHTML = show.map((l) => `
    <div class="log-line k-${l.kind}">
      <span class="log-time">${l.t.toFixed(1)}s</span>
      <span class="log-kind">${esc(KIND_LABEL[l.kind] || l.kind)}</span>
      <span class="log-text"><b>${esc(shortName(sim, l.actor))}</b> ${esc(l.text)}</span>
    </div>`).join('') || '<div class="insp-empty">No events in this filter yet.</div>';
  el.log.scrollTop = el.log.scrollHeight;
}

// ---------- bottom panel: comms / timeline / tasks ----------
let bottomFlash = { text: '', until: 0 };
function flashBottom(text) { bottomFlash = { text, until: performance.now() + 6000 }; }

function renderComms() {
  if (!sim) { el.bpComms.innerHTML = ''; return; }
  const msgs = (sim.messages || []).filter((m) => m.type !== 'status');
  const show = msgs.slice(-40);
  const lastId = msgs.length ? msgs[msgs.length - 1].id : 0;
  el.bpComms.innerHTML = show.length ? show.map((m) => {
    const p = m.priority || 1;
    const routeFrom = m.from.startsWith('role:') ? `${ROLE_SPECS[m.from.slice(5)]?.label ?? m.from} team` : shortName(sim, m.from);
    return `<div class="comm-row p${p}">
      <span class="comm-time">${m.t.toFixed(1)}s</span>
      <span class="comm-route">${esc(routeFrom)} <span class="to">→ ${esc(destName(sim, m.to))}</span></span>
      <span class="comm-text" title="${esc(m.text)}">${esc(m.text)}</span>
      <span class="comm-prio p${p}">${PRIORITY_NAME[p] || 'normal'}</span>
    </div>`;
  }).join('') : '<div class="bp-empty">No agent communication yet. Start the simulation to watch units bid, negotiate and report.</div>';
  if (lastId !== lastCommId) { lastCommId = lastId; el.bpComms.scrollTop = el.bpComms.scrollHeight; }
}

function renderTimeline() {
  if (!sim) { el.bpTimeline.innerHTML = ''; return; }
  const lines = sim.log.filter((l) => l.kind !== 'message' && l.kind !== 'system').slice(-40);
  el.bpTimeline.innerHTML = lines.length ? lines.map((l) => `
    <div class="tl-row">
      <span class="comm-time">${l.t.toFixed(1)}s</span>
      <span class="tl-kind k-${l.kind}">${esc(KIND_LABEL[l.kind] || l.kind)}</span>
      <span class="tl-text"><b>${esc(shortName(sim, l.actor))}</b> ${esc(l.text)}</span>
    </div>`).join('') : '<div class="bp-empty">Events will appear here as the city reacts.</div>';
  el.bpTimeline.scrollTop = el.bpTimeline.scrollHeight;
}

function renderTasks() {
  if (!sim) { el.bpTasks.innerHTML = ''; return; }
  const open = sim.incidents.filter((i) => i.status !== 'completed').sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  if (!open.length) {
    el.bpTasks.innerHTML = `<div class="bp-empty">No open emergencies. ${sim.incidents.length} resolved so far.</div>`;
    return;
  }
  el.bpTasks.innerHTML = open.map((i) => {
    const frac = Math.max(0, Math.min(1, i.workDone / i.workRequired));
    const units = (i.units || []).map((u) => shortName(sim, u)).join(' + ') || 'unassigned';
    return `<div class="task-row">
      <span class="task-name">${i.id} · ${esc(i.siteName)}</span>
      <div class="task-bar"><i style="width:${Math.round(frac * 100)}%"></i></div>
      <span class="task-meta">${Math.round(frac * 100)}% · ${esc(units)} · sev ${i.severity}</span>
    </div>`;
  }).join('');
}

function updateBottom() {
  const cutoff = performance.now() > bottomFlash.until ? '' : bottomFlash.text;
  if (bottomTab === 'comms') {
    renderComms();
    el.bpCount.textContent = cutoff || `${(sim?.messages || []).filter((m) => m.type !== 'status').length} messages`;
  } else if (bottomTab === 'timeline') {
    renderTimeline();
    el.bpCount.textContent = cutoff || `${sim?.log.filter((l) => l.kind !== 'message' && l.kind !== 'system').length} events`;
  } else {
    renderTasks();
    el.bpCount.textContent = cutoff || `${sim?.incidents.filter((i) => i.status !== 'completed').length || 0} open tasks`;
  }
}

// ---------- main UI update ----------
function updateUI() {
  if (!sim) return;
  const m = sim.computeMetrics();
  el.time.innerHTML = `${m.t.toFixed(1)}<span class="unit">s</span>`;
  const activeAgents = sim.agents.filter((a) => !a.failed && !a.silent).length;
  el.hudAgents.textContent = `${activeAgents}/${sim.agents.length}`;
  el.hudIncidents.textContent = String(m.activeEmergencies);
  // mobile-game HUD values
  if (el.gmMoney) {
    const money = (m.completed || 0) * 1200 + (m.created || 0) * 100;
    el.gmMoney.textContent = `$${(money / 1000).toFixed(2)}K`;
  }
  if (el.gmExt) {
    const fires = sim.incidents.filter((i) => i.type === 'fire');
    const done = fires.filter((i) => i.status === 'completed').length;
    const pct = fires.length ? Math.round((done / fires.length) * 100) : 0;
    el.gmExt.textContent = `Extinguished ${pct}%`;
  }
  if (el.gmDest) {
    const fires = sim.incidents.filter((i) => i.type === 'fire');
    const active = fires.filter((i) => i.status !== 'completed').length;
    const pct = fires.length ? Math.round((active / fires.length) * 100) : 0;
    el.gmDest.textContent = `Destroyed ${pct}%`;
  }
  el.runProgress.style.width = `${Math.min(1, m.t / sim.config.spawnEnd) * 100}%`;
  renderMetrics(m);
  renderIncidents();
  renderAgents(m);
  if (activeTab === 'compare') renderHistory(m);
  if (activeTab === 'log') updateLog();
  drawChart(m);
  renderSelection();
  updateBottom();
  syncButtons();
}

// ---------- export helpers ----------
function downloadFile(name, content, type = 'text/plain') {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
el.exportLog.addEventListener('click', () => {
  if (!sim) return;
  const lines = [`Urban Fire Emergency - execution log`, `AIDE3313 Assignment 4`, `Generated: ${new Date().toISOString()}`, `Seed: ${sim.config.seed} | Agents: ${sim.config.population} | Workload: ${sim.config.load} | Fault: ${sim.config.fault ? 'yes' : 'no'}`, ''];
  for (const l of sim.log) lines.push(`[${l.t.toFixed(1).padStart(6)}s] ${(KIND_LABEL[l.kind] || l.kind).padEnd(11)} ${(shortName(sim, l.actor)).padEnd(20)} ${l.text}`);
  lines.push('', '--- Structured message transcript ---');
  for (const m of sim.messages || []) {
    if (m.type === 'status') continue;
    lines.push(`[${m.t.toFixed(1).padStart(6)}s] ${(PRIORITY_NAME[m.priority] || 'normal').padEnd(8)} ${shortName(sim, m.from)} -> ${destName(sim, m.to)}: ${m.text}`);
  }
  downloadFile(`urban-fire-log-seed${sim.config.seed}-t${sim.time || sim.t.toFixed(0)}.txt`, lines.join('\n'));
});

// ---------- trials + experiments ----------
const METRIC_KEYS = [
  'completionRate', 'avgResponseTime', 'avgCompletionTime', 'controlMessages', 'utilization', 'failuresDetected',
  'recoveries', 'tasksReassigned', 'failedTasks', 'waterUsed', 'suppliesUsed', 'avgCommDelay', 'responseEffectiveness',
  'conflictsResolved', 'replans', 'escalations', 'resupplyDelivered', 'supportRequests', 'created', 'completed',
];
function saveTrialRecord(rec, configKey, extra = {}) {
  const cfg = EXPERIMENT_CONFIGS[configKey];
  const record = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    configKey,
    experiment: cfg?.experiment ?? 'custom',
    scenario: 'Urban Fire Emergency',
    label: cfg?.label ?? 'Custom configuration',
    population: rec.population,
    load: rec.load,
    fault: rec.fault,
    seed: rec.seed,
    batch: true,
    metrics: rec.metrics,
    ...extra,
  };
  history.push(record);
  return record;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runTrialsFor(configKey, reps = 5, onProgress) {
  const cfg = EXPERIMENT_CONFIGS[configKey];
  if (!cfg) return [];
  const out = [];
  for (let i = 0; i < Math.min(reps, cfg.seeds.length); i++) {
    const seed = cfg.seeds[i];
    await sleep(15);
    const rec = runTrial({ population: cfg.population, load: cfg.load, fault: cfg.fault, seed });
    rec.configKey = configKey;
    saveTrialRecord(rec, configKey);
    out.push(rec);
    if (onProgress) onProgress(i + 1, reps);
  }
  saveHistory();
  return out;
}

el.trials.addEventListener('click', async () => {
  if (el.trials.disabled) return;
  const cfg = currentConfig();
  const key = configKeyFor(cfg.population, cfg.load, cfg.fault);
  const preset = EXPERIMENT_CONFIGS[key];
  const seeds = preset ? preset.seeds : SEEDS;
  el.trials.disabled = true;
  const original = el.trials.textContent;
  el.trials.textContent = 'Running 5 trials…';
  for (const seed of seeds) {
    await sleep(15);
    const rec = runTrial({ population: cfg.population, load: cfg.load, fault: cfg.fault, seed });
    saveTrialRecord({ ...rec, population: cfg.population, load: cfg.load, fault: cfg.fault, seed }, key);
  }
  saveHistory();
  el.trials.disabled = false;
  el.trials.textContent = original;
  activateTab('compare');
  el.historyNote.innerHTML = `<b style="color:#c3cde2">${preset ? preset.label : 'Custom configuration'}</b><br>Saved 5 new trials (seeds ${seeds.join(', ')}). Historical averages now include them.`;
  updateUI();
  if (!el.expModal.classList.contains('hidden')) renderExperiments();
});

// ---------- experiments modal ----------
el.expBtn.addEventListener('click', () => { el.expModal.classList.remove('hidden'); renderExperiments(); });
el.expClose.addEventListener('click', () => el.expModal.classList.add('hidden'));
el.expModal.addEventListener('click', (e) => { if (e.target === el.expModal) el.expModal.classList.add('hidden'); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !el.expModal.classList.contains('hidden')) el.expModal.classList.add('hidden'); });

function avgOf(runs, key) {
  if (!runs.length) return null;
  return runs.reduce((s, r) => s + (r.metrics[key] ?? 0), 0) / runs.length;
}
function stdOf(runs, key) {
  if (!runs.length) return 0;
  const mean = avgOf(runs, key);
  return Math.sqrt(runs.reduce((s, r) => s + ((r.metrics[key] ?? 0) - mean) ** 2, 0) / runs.length);
}
function runsFor(key) { return history.filter((r) => r.configKey === key); }
function fmtAvg(runs, key, dec = 1, unit = '') {
  const v = avgOf(runs, key);
  if (v == null) return '—';
  return `${v.toFixed(dec)}${unit}`;
}

function openConfigInCity(key) {
  const cfg = EXPERIMENT_CONFIGS[key];
  if (!cfg) return;
  el.pop.value = String(cfg.population);
  el.load.value = cfg.load;
  el.fault.checked = Boolean(cfg.fault);
  el.seed.value = String(cfg.seeds[0]);
  running = false; paused = false; speed = Number(el.speed.value) || 1;
  newSim();
  syncButtons();
  el.expModal.classList.add('hidden');
  flashBottom(`${cfg.label} loaded. Press Start to watch it live`);
}

function setExpProgress(key, done, total) {
  const bar = document.querySelector(`[data-exp-progress="${key}"] i`);
  if (bar) bar.style.width = `${Math.round((done / total) * 100)}%`;
  const lbl = document.querySelector(`[data-exp-status="${key}"]`);
  if (lbl) lbl.textContent = done >= total ? `${total} trials saved` : `Running trial ${done} of ${total}…`;
}

async function expRunTrials(key) {
  if (expBusy) return;
  expBusy = true;
  const btn = document.querySelector(`[data-exp-run="${key}"]`);
  if (btn) btn.disabled = true;
  setExpProgress(key, 0, 5);
  await runTrialsFor(key, 5, (done) => setExpProgress(key, done, 5));
  expBusy = false;
  renderExperiments();
  updateUI();
}
async function expRunOne(key) {
  if (expBusy) return;
  expBusy = true;
  const cfg = EXPERIMENT_CONFIGS[key];
  setExpProgress(key, 0, 1);
  await sleep(20);
  const rec = runTrial({ population: cfg.population, load: cfg.load, fault: cfg.fault, seed: cfg.seeds[0] });
  saveTrialRecord(rec, key);
  saveHistory();
  expBusy = false;
  setExpProgress(key, 1, 1);
  renderExperiments();
  updateUI();
}

el.expJson.addEventListener('click', () => {
  downloadFile('aide3313-experiment-history.json', JSON.stringify({
    exportedAt: new Date().toISOString(),
    experiments: Object.values(EXPERIMENT_CONFIGS).map((c) => ({ key: c.key, experiment: c.experiment, label: c.label, population: c.population, load: c.load, fault: c.fault, seeds: c.seeds })),
    runs: history,
  }, null, 2), 'application/json');
});
el.expCsv.addEventListener('click', () => {
  const headers = ['timestamp', 'experiment', 'configKey', 'scenario', 'population', 'load', 'fault', 'seed', 'completionRate', 'avgResponseTime', 'avgCompletionTime', 'controlMessages', 'utilization', 'failuresDetected', 'recoveries', 'tasksReassigned', 'failedTasks', 'waterUsed', 'suppliesUsed', 'avgCommDelay', 'responseEffectiveness'];
  const rows = history.map((r) => [r.timestamp, r.experiment ?? '', r.configKey, r.scenario ?? 'Urban Fire Emergency', r.population, r.load, r.fault ? 'yes' : 'no', r.seed, ...METRIC_KEYS.filter((k) => !['conflictsResolved', 'replans', 'escalations', 'resupplyDelivered', 'supportRequests', 'created', 'completed'].includes(k)).map((k) => r.metrics[k] ?? 0)].map((v) => (typeof v === 'string' && v.includes(',') ? `"${v}"` : v)));
  downloadFile('aide3313-experiment-history.csv', [headers.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n', 'text/csv');
});

function importRecordedBatch() {
  const gen = RECORDED?.generatedAt || new Date().toISOString();
  let added = 0;
  for (const t of RECORDED?.trials || []) {
    const key = t.configKey;
    if (!key) continue;
    let fault = null;
    try { fault = t.fault ? JSON.parse(t.fault) : null; } catch { fault = null; }
    const metrics = {};
    for (const k of METRIC_KEYS) if (typeof t[k] === 'number') metrics[k] = t[k];
    if (history.some((h) => h.imported && h.configKey === key && h.seed === t.seed)) continue;
    history.push({
      id: `imp-${key}-${t.seed}`,
      timestamp: gen,
      configKey: key,
      experiment: EXPERIMENT_CONFIGS[key]?.experiment ?? 'custom',
      scenario: 'Urban Fire Emergency',
      label: t.label,
      population: t.population,
      load: t.load,
      fault,
      seed: t.seed,
      batch: true,
      imported: true,
      metrics,
    });
    added++;
  }
  saveHistory();
  renderExperiments();
  updateUI();
  flashBottom(`${added} recorded trials imported from the headless batch (npm run experiments)`);
}

function expConfigCard(key, { note = '', showOpen = true } = {}) {
  const cfg = EXPERIMENT_CONFIGS[key];
  const runs = runsFor(key);
  const ok = runs.length >= 5;
  return `<div class="exp-config">
    <div class="exp-row2">
      <h4>${esc(cfg.label)}</h4>
      <span class="exp-badge ${ok ? 'ok' : 'pending'}">${ok ? '✓' : '•'} ${runs.length} recorded trial${runs.length === 1 ? '' : 's'}</span>
    </div>
    <div class="meta">${cfg.population} agents · ${cfg.load === 'normal' ? 'normal workload' : cfg.load === 'high' ? '2× emergencies' : '3× emergencies'} · ${cfg.fault ? `fault injected at t=${cfg.fault.at}s` : 'no injected fault'} · seeds ${cfg.seeds.join(', ')}${note ? ` · ${note}` : ''}</div>
    <div class="exp-stats">
      <div class="exp-stat"><div class="k">Completion</div><div class="v">${fmtAvg(runs, 'completionRate', 1, '%')}</div><div class="s">mean of ${runs.length || 0}</div></div>
      <div class="exp-stat"><div class="k">Response</div><div class="v">${fmtAvg(runs, 'avgResponseTime', 2, 's')}</div><div class="s">avg</div></div>
      <div class="exp-stat"><div class="k">Messages</div><div class="v">${fmtAvg(runs, 'controlMessages', 0)}</div><div class="s">control msgs</div></div>
      <div class="exp-stat"><div class="k">Utilization</div><div class="v">${fmtAvg(runs, 'utilization', 1, '%')}</div><div class="s">field agents</div></div>
      <div class="exp-stat"><div class="k">Failures / recov.</div><div class="v">${fmtAvg(runs, 'failuresDetected', 1)} / ${fmtAvg(runs, 'recoveries', 1)}</div><div class="s">detected / recovered</div></div>
      <div class="exp-stat"><div class="k">Reassigned</div><div class="v">${fmtAvg(runs, 'tasksReassigned', 1)}</div><div class="s">tasks moved</div></div>
    </div>
    <div class="exp-actions">
      <button class="btn small" data-exp-run="${key}">Repeat 5 trials</button>
      <button class="btn small ghost" data-exp-one="${key}">Run 1 trial</button>
      ${showOpen ? `<button class="btn small ghost" data-exp-open="${key}">Open in city</button>` : ''}
    </div>
    <div class="exp-progress" data-exp-progress="${key}"><i></i></div>
    <div class="meta" data-exp-status="${key}">${runs.length ? `Last saved: ${new Date(runs[runs.length - 1].timestamp).toLocaleString()}` : 'No trials yet for this configuration'}</div>
  </div>`;
}

function expBarChart(canvasId, title, keys, metric, dec, unit, color) {
  return `<div class="exp-chart-card"><div class="title">${esc(title)}</div><canvas id="${canvasId}" data-metric="${metric}" data-keys="${keys.join(',')}" data-dec="${dec}" data-unit="${unit}" data-color="${color}"></canvas></div>`;
}
function drawBarChart(canvas, data, dec, unit, color) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || 250, h = canvas.clientHeight || 110;
  canvas.width = Math.floor(w * dpr); canvas.height = Math.floor(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const maxVal = Math.max(1, ...data.map((d) => d.value ?? 0));
  const padB = 30, padT = 16, padL = 8, padR = 8;
  const bw = (w - padL - padR) / data.length;
  data.forEach((d, i) => {
    const x = padL + i * bw + bw * 0.16;
    const bwidth = bw * 0.68;
    const val = d.value ?? 0;
    const bh = d.value == null ? 0 : (val / maxVal) * (h - padT - padB);
    const y = h - padB - bh;
    ctx.fillStyle = d.value == null ? 'rgba(255,255,255,0.08)' : color;
    ctx.beginPath();
    ctx.roundRect(x, y, bwidth, Math.max(bh, 2), 4);
    ctx.fill();
    ctx.fillStyle = d.value == null ? '#5d6a86' : '#e8eefb';
    ctx.font = '600 10px Inter, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.fillText(d.value == null ? '—' : `${val.toFixed(dec)}${unit}`, x + bwidth / 2, y - 3);
    ctx.fillStyle = '#7f8ba6';
    ctx.font = '500 9px Inter, sans-serif';
    ctx.textBaseline = 'top';
    String(d.label).split('\n').forEach((line, li) => ctx.fillText(line, x + bwidth / 2, h - padB + 4 + li * 10));
  });
}

function renderExpCharts() {
  const defs = [
    { keys: ['small6', 'highload', 'medium10'], metric: 'avgResponseTime', dec: 2, unit: 's', color: '#5aa9ff' },
    { keys: ['small6', 'highload', 'medium10'], metric: 'completionRate', dec: 1, unit: '%', color: '#3ddc97' },
    { keys: ['small6', 'highload', 'medium10'], metric: 'controlMessages', dec: 0, unit: '', color: '#ffb020' },
    { keys: ['small6', 'highload', 'medium10'], metric: 'utilization', dec: 1, unit: '%', color: '#b388ff' },
    { keys: ['small6', 'highload', 'medium10'], metric: 'waterUsed', dec: 0, unit: '', color: '#ff9f43' },
    { keys: ['small6', 'highload', 'medium10'], metric: 'avgCompletionTime', dec: 1, unit: 's', color: '#4cc9f0' },
  ];
  for (const d of defs) {
    const canvas = document.getElementById(`exp-chart-${d.metric}`);
    if (!canvas) continue;
    const labels = { small6: '6 agents', highload: '8 agents', medium10: '10 agents' };
    const data = d.keys.map((k) => ({ label: labels[k] || k, value: avgOf(runsFor(k), d.metric) }));
    drawBarChart(canvas, data, d.dec, d.unit, d.color);
  }
  for (const canvas of el.expBody.querySelectorAll('.exp-chart-card canvas[data-metric]')) {
    if (canvas.id === 'exp-chart-metric') continue;
    const m = canvas.dataset.metric, dec = Number(canvas.dataset.dec), unit = canvas.dataset.unit, color = canvas.dataset.color;
    const keys = (canvas.dataset.keys || '').split(',').filter(Boolean);
    const labels = { small6: '6 agents', highload: '8 agents', medium10: '10 agents', baseline: '8 agents normal', failure: '8 agents fault' };
    drawBarChart(canvas, keys.map((k) => ({ label: labels[k] || k, value: avgOf(runsFor(k), m) })), dec, unit, color);
  }
}

function renderExperiments() {
  if (el.expModal.classList.contains('hidden')) return;
  const m = sim ? sim.computeMetrics() : null;
  const totalRuns = history.length;
  const imported = history.filter((r) => r.imported).length;
  const exp1 = runsFor('baseline');
  const exp2 = runsFor('failure');
  const exp3Keys = ['small6', 'highload', 'medium10'];

  const configRows = exp3Keys.map((k) => {
    const cfg = EXPERIMENT_CONFIGS[k];
    const runs = runsFor(k);
    const ok = runs.length >= 5;
    return `<tr>
      <td><b>${k === 'small6' ? 'Small team' : k === 'highload' ? 'High workload' : 'Scaled team'}</b> · ${cfg.population} agents, 2× load</td>
      <td class="num">${runs.length}${ok ? ' ✓' : ''}</td>
      <td class="num">${fmtAvg(runs, 'completionRate', 1)}%</td>
      <td class="num">${fmtAvg(runs, 'avgResponseTime', 2)} s</td>
      <td class="num">${fmtAvg(runs, 'avgCompletionTime', 1)} s</td>
      <td class="num">${fmtAvg(runs, 'controlMessages', 0)}</td>
      <td class="num">${fmtAvg(runs, 'utilization', 1)}%</td>
      <td class="num">${fmtAvg(runs, 'failuresDetected', 1)} / ${fmtAvg(runs, 'recoveries', 1)}</td>
      <td class="num">${fmtAvg(runs, 'waterUsed', 0)}</td>
    </tr>`;
  }).join('');

  const tableRuns = [...history].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 40);
  const runRows = tableRuns.map((r) => `<tr>
    <td>${new Date(r.timestamp).toLocaleString()}</td>
    <td>${esc(EXPERIMENT_CONFIGS[r.configKey]?.label || r.label || r.configKey || 'custom')}${r.imported ? ' (batch file)' : ''}</td>
    <td>${r.population}</td>
    <td>${esc(r.load)}</td>
    <td>${r.seed}</td>
    <td class="num">${fmt(r.metrics.completionRate, 1)}%</td>
    <td class="num">${fmt(r.metrics.avgResponseTime, 2)} s</td>
    <td class="num">${fmt(r.metrics.controlMessages, 0)}</td>
    <td class="num">${fmt(r.metrics.utilization, 1)}%</td>
    <td class="num">${fmt(r.metrics.failuresDetected ?? 0, 0)} / ${fmt(r.metrics.recoveries ?? 0, 0)}</td>
    <td class="num">${fmt(r.metrics.tasksReassigned ?? 0, 0)}</td>
  </tr>`).join('') || '<tr><td colspan="11" style="color:#7f8ba6">No runs saved yet. Run trials below, or import the recorded batch.</td></tr>';

  el.expBody.innerHTML = `
    <div class="exp-card">
      <div class="exp-row2">
        <div>
          <h3>Recorded results</h3>
          <p class="exp-desc">Every number below comes from timestamped simulation runs with fixed seeds. The current live run: <b>${m ? `${m.population} agents · ${m.load} workload · seed ${m.seed} · ${m.completed}/${m.created} resolved · ${m.controlMessages} messages` : 'not started'}</b>.</p>
        </div>
        <div class="exp-actions">
          <button class="btn small" id="btn-import-recorded">Import recorded batch (${RECORDED?.trials?.length || 0} runs from npm run experiments)</button>
        </div>
      </div>
      <div class="exp-stats">
        <div class="exp-stat"><div class="k">Saved runs here</div><div class="v">${totalRuns}</div><div class="s">stored in this browser</div></div>
        <div class="exp-stat"><div class="k">Imported batch</div><div class="v">${imported}</div><div class="s">from results/experiment-results.json</div></div>
        <div class="exp-stat"><div class="k">Batch generated</div><div class="v" style="font-size:10.5px">${RECORDED?.generatedAt ? new Date(RECORDED.generatedAt).toLocaleDateString() : '—'}</div><div class="s">headless runner</div></div>
        <div class="exp-stat"><div class="k">Configurations</div><div class="v">${Object.keys(EXPERIMENT_CONFIGS).length}</div><div class="s">each with 5 seeds</div></div>
      </div>
    </div>

    <div class="exp-card">
      <h3>Experiment 1 · Normal operation</h3>
      <p class="exp-desc">Shows simultaneous fires, agent communication, Contract Net allocation, multi-unit firefighting, rescue and medical coordination, limited water and supplies, and full resolution under normal workload.</p>
      ${expConfigCard('baseline')}
    </div>

    <div class="exp-card">
      <h3>Experiment 2 · Failure and recovery</h3>
      <p class="exp-desc">An active firefighter stops responding at t = 25 s. The coordinator detects the missed heartbeat after the timeout, receives the failure, returns the unfinished task to the Contract Net, picks a replacement and recovery continues.</p>
      ${expConfigCard('failure')}
      ${exp2.length ? `<div class="exp-note">Across ${exp2.length} recorded runs: failures detected ${fmtAvg(exp2, 'failuresDetected', 1)}, recoveries ${fmtAvg(exp2, 'recoveries', 1)}, tasks reassigned ${fmtAvg(exp2, 'tasksReassigned', 1)}, completion ${fmtAvg(exp2, 'completionRate', 1)}% vs ${fmtAvg(exp1, 'completionRate', 1)}% in normal operation, response ${fmtAvg(exp2, 'avgResponseTime', 2)} s vs ${fmtAvg(exp1, 'avgResponseTime', 2)} s.</div>` : ''}
    </div>

    <div class="exp-card">
      <h3>Experiment 3 · Scalability and workload</h3>
      <p class="exp-desc">Compares a 6-agent team, the standard 8-agent team and a 10-agent team under the same 2× emergency workload and the same random seeds. Charts show the historical averages of the saved trials; run repetitions to fill or refresh them.</p>
      <div class="exp-configs">
        ${expConfigCard('small6')}
        ${expConfigCard('highload', { note: 'reference team size' })}
        ${expConfigCard('medium10')}
      </div>
      <div class="exp-charts">
        <div class="exp-chart-card"><div class="title">Average response time (lower is better)</div><canvas id="exp-chart-avgResponseTime"></canvas></div>
        <div class="exp-chart-card"><div class="title">Task completion rate</div><canvas id="exp-chart-completionRate"></canvas></div>
        <div class="exp-chart-card"><div class="title">Communication volume (control messages)</div><canvas id="exp-chart-controlMessages"></canvas></div>
        <div class="exp-chart-card"><div class="title">Agent utilization</div><canvas id="exp-chart-utilization"></canvas></div>
        <div class="exp-chart-card"><div class="title">Water consumption</div><canvas id="exp-chart-waterUsed"></canvas></div>
        <div class="exp-chart-card"><div class="title">Average task completion time</div><canvas id="exp-chart-avgCompletionTime"></canvas></div>
      </div>
      <div class="exp-table-wrap">
        <table class="exp-table">
          <thead><tr><th>Configuration</th><th>Trials</th><th>Completion</th><th>Avg response</th><th>Avg completion</th><th>Messages</th><th>Utilization</th><th>Failures / recov.</th><th>Water used</th></tr></thead>
          <tbody>${configRows}</tbody>
        </table>
      </div>
      <div class="exp-note">Read the comparison across the row: adding agents reduces response time and raises message volume, while utilization per agent falls because work is shared.</div>
    </div>

    <div class="exp-card">
      <h3>Recorded experiment results</h3>
      <p class="exp-desc">Every saved run with its seed, workload and measured metrics. Use the export buttons above to download this table as CSV or JSON for the assignment evidence.</p>
      <div class="exp-table-wrap">
        <table class="exp-table">
          <thead><tr><th>Timestamp</th><th>Experiment / configuration</th><th>Agents</th><th>Load</th><th>Seed</th><th>Completion</th><th>Avg response</th><th>Messages</th><th>Utilization</th><th>Failures / recov.</th><th>Reassigned</th></tr></thead>
          <tbody>${runRows}</tbody>
        </table>
      </div>
    </div>`;

  el.expBody.querySelector('#btn-import-recorded')?.addEventListener('click', importRecordedBatch);
  el.expBody.querySelectorAll('[data-exp-run]').forEach((b) => b.addEventListener('click', () => expRunTrials(b.dataset.expRun)));
  el.expBody.querySelectorAll('[data-exp-one]').forEach((b) => b.addEventListener('click', () => expRunOne(b.dataset.expOne)));
  el.expBody.querySelectorAll('[data-exp-open]').forEach((b) => b.addEventListener('click', () => openConfigInCity(b.dataset.expOpen)));
  requestAnimationFrame(renderExpCharts);
  for (const k of ['baseline', 'failure', 'small6', 'highload', 'medium10']) {
    const runs = runsFor(k);
    const bar = document.querySelector(`[data-exp-progress="${k}"] i`);
    if (bar) bar.style.width = `${Math.min(5, runs.length) * 20}%`;
  }
}

// ---------- main loop ----------
function frame(ts) {
  const now = ts / 1000;
  const realDt = Math.min(0.25, Math.max(0, now - (frame.last || now)));
  frame.last = now;
  if (sim && running && !paused && !sim.finished) {
    const steps = Math.min(320, Math.floor((realDt * speed) / 0.1));
    for (let i = 0; i < steps; i++) {
      sim.step(0.1);
      if (sim.finished) break;
    }
    if (sim.finished) onFinished();
  }
  if (sim) scene.sync(sim, performance.now() / 1000);
  scene.render();
  if (now - lastUiAt > 0.18) {
    lastUiAt = now;
    updateUI();
  }
  requestAnimationFrame(frame);
}

// ---------- boot ----------
newSim();
syncButtons();
requestAnimationFrame(frame);
