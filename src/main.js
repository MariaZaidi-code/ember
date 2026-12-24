// UI controller: wires Simulation, Three.js SceneView, live dashboard, history and experiments.
import { Simulation } from './sim/engine.js';
import { EXPERIMENT_CONFIGS, ROLE_SPECS } from './sim/config.js';
import { runTrial } from './sim/experiments.js';
import { SceneView } from './scene.js';

const $ = (id) => document.getElementById(id);
const STORAGE_KEY = 'aide3313-runs-v1';

const el = {
  start: $('btn-start'), pause: $('btn-pause'), resume: $('btn-resume'), reset: $('btn-reset'),
  speed: $('sel-speed'), pop: $('sel-pop'), load: $('sel-load'), fault: $('chk-fault'), seed: $('inp-seed'),
  statusPill: $('status-pill'), statusText: $('status-text'), outcome: $('outcome-tag'), time: $('hud-time'),
  runProgress: $('run-progress'), runTrack: document.querySelector('.runbar-track'),
  metrics: $('metrics'), chart: $('chart'), agentList: $('agent-list'),
  historyBody: document.querySelector('#history-table tbody'), historyNote: $('history-note'),
  trials: $('btn-trials'), log: $('log'), logFilter: $('sel-logfilter'), logCount: $('log-count'),
  selCard: $('selection-card'), selTitle: $('selection-title'), selBody: $('selection-body'),
  disable: $('btn-disable'), repair: $('btn-repair'), clearSel: $('btn-clear-sel'), focus: $('btn-focus'),
};

let sim = null;
let running = false;
let paused = false;
let speed = 1;
let selectedId = null;
let history = loadHistory();
let lastUiAt = 0;
let lastLogSeq = -1;
let activeTab = 'agents';

const scene = new SceneView($('scene-root'), { onSelect: (id) => selectAgent(id) });
window.__sceneView = scene; // debug handle for camera inspection

// ---------- history storage ----------
function loadHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}
function saveHistory() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(history.slice(-200))); } catch { /* storage full */ }
}

// ---------- tabs ----------
function activateTab(name) {
  activeTab = name;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === name));
  lastLogSeq = -1;
  updateUI();
}
document.querySelectorAll('.tab').forEach((b) => {
  b.addEventListener('click', () => activateTab(b.dataset.tab));
});

// ---------- configuration ----------
function currentConfig() {
  return {
    population: Number(el.pop.value),
    load: el.load.value,
    fault: el.fault.checked ? { ...EXPERIMENT_CONFIGS.failure.fault } : null,
    seed: Math.max(1, Math.floor(Number(el.seed.value) || 101)),
  };
}
function configKeyFor(pop, load, fault) {
  for (const [key, cfg] of Object.entries(EXPERIMENT_CONFIGS)) {
    if (cfg.population === pop && cfg.load === load && Boolean(cfg.fault) === Boolean(fault)) return key;
  }
  return 'custom';
}

function newSim() {
  sim = new Simulation(currentConfig());
  window.__sim = sim; // debug handle for inspection
  selectedId = null;
  scene.setSelected(null);
  lastLogSeq = -1;
  el.selCard.classList.add('hidden');
  setStatus('Ready', 'ready');
  updateUI();
}

function setStatus(text, state) {
  el.statusText.textContent = text;
  el.statusPill.dataset.state = state;
}

function syncButtons() {
  el.start.disabled = running;
  el.pause.disabled = !running || paused || (sim && sim.finished);
  el.resume.disabled = !paused || (sim && sim.finished);
  el.reset.disabled = !sim;
  const lock = running;
  el.pop.disabled = lock;
  el.load.disabled = lock;
  el.fault.disabled = lock;
  el.seed.disabled = lock;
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

el.disable.addEventListener('click', () => {
  if (!sim || !selectedId) return;
  sim.injectFailure(selectedId);
  updateUI();
});
el.repair.addEventListener('click', () => {
  if (!sim || !selectedId) return;
  const a = sim.agentById(selectedId);
  if (a) sim.repairAgent(a);
  updateUI();
});
el.clearSel.addEventListener('click', () => {
  selectedId = null;
  scene.setSelected(null);
  el.selCard.classList.add('hidden');
  updateUI();
});
el.focus.addEventListener('click', () => {
  const on = document.body.classList.toggle('focus');
  el.focus.setAttribute('aria-pressed', String(on));
  // the inspector lives in the right panel, so clear the selection when hiding panels
  if (on && selectedId) { selectedId = null; scene.setSelected(null); el.selCard.classList.add('hidden'); }
});

el.trials.addEventListener('click', () => {
  const cfg = currentConfig();
  const key = configKeyFor(cfg.population, cfg.load, cfg.fault);
  const preset = EXPERIMENT_CONFIGS[key];
  const seeds = preset ? preset.seeds : [101, 202, 303, 404, 505];
  el.trials.disabled = true;
  el.trials.textContent = 'Running 5 trials…';
  setTimeout(() => {
    for (const seed of seeds) {
      const rec = runTrial({ population: cfg.population, load: cfg.load, fault: cfg.fault, seed });
      history.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        timestamp: new Date().toISOString(),
        configKey: key,
        population: cfg.population,
        load: cfg.load,
        fault: cfg.fault,
        seed,
        batch: true,
        metrics: rec.metrics,
      });
    }
    saveHistory();
    el.trials.disabled = false;
    el.trials.textContent = 'Run 5 trials';
    activateTab('compare');
    el.historyNote.textContent = `Saved 5 new trials (seeds ${seeds.join(', ')}) for "${preset ? preset.label : 'custom config'}". Historical averages now include them.`;
  }, 30);
});

// ---------- selection ----------
function selectAgent(id) {
  if (!sim) return;
  const a = sim.agentById(id);
  if (!a) return;
  selectedId = id;
  scene.setSelected(id);
  if (document.body.classList.contains('focus')) {
    document.body.classList.remove('focus');
    el.focus.setAttribute('aria-pressed', 'false');
  }
  if (activeTab !== 'agents') activateTab('agents');
  renderSelection();
  renderAgents(sim.computeMetrics());
}

function renderSelection() {
  if (!sim || !selectedId) { el.selCard.classList.add('hidden'); return; }
  const a = sim.agentById(selectedId);
  if (!a) { el.selCard.classList.add('hidden'); return; }
  el.selCard.classList.remove('hidden');
  const color = ROLE_SPECS[a.role].color;
  el.selTitle.innerHTML = `<span class="agent-dot" style="background:${color};margin-top:0"></span>${a.id} <span class="agent-role">· ${a.label}</span>`;
  const util = (a.role === 'coordinator' ? sim.elapsed : a.busyTime) / Math.max(sim.elapsed, 0.001) * 100;
  const stateLabel = a.failed ? 'failed' : a.silent ? 'disabled' : a.state;
  let resHtml = '';
  if (a.role === 'firefighter') {
    const f = a.water / 100;
    resHtml = `<div class="full"><span class="insp-k">Water tank · ${a.water.toFixed(0)} / 100</span><div class="mini-bar"><i style="width:${f * 100}%;background:${f > 0.35 ? '#3ddc97' : f > 0.15 ? '#ffb020' : '#ff5a5a'}"></i></div></div>`;
  } else if (a.role === 'medical') {
    const f = a.supplies / 8;
    resHtml = `<div class="full"><span class="insp-k">Medical supplies · ${a.supplies.toFixed(1)} / 8</span><div class="mini-bar"><i style="width:${f * 100}%;background:${f > 0.35 ? '#3ddc97' : f > 0.15 ? '#ffb020' : '#ff5a5a'}"></i></div></div>`;
  } else if (a.role === 'logistics') {
    resHtml = `<div><span class="insp-k">Delivery</span><span class="insp-v">${a.resupplyReq ? a.resupplyReq.id : 'idle'}</span></div>`;
  }
  el.selBody.innerHTML = `
    <div class="insp-grid">
      <div><span class="insp-k">State</span><span class="insp-v"><span class="badge b-${stateLabel}">${stateLabel}</span></span></div>
      <div><span class="insp-k">Task</span><span class="insp-v">${a.taskId ?? '—'}</span></div>
      ${resHtml}
      <div><span class="insp-k">Position</span><span class="insp-v">${a.pos.x.toFixed(1)}, ${a.pos.z.toFixed(1)}</span></div>
      <div><span class="insp-k">Utilization</span><span class="insp-v">${util.toFixed(0)}%</span></div>
      <div class="full"><span class="insp-k">Last decision</span><span class="insp-v">${esc(a.lastDecision || '—')}</span></div>
    </div>`;
  const isCoordinator = a.role === 'coordinator';
  el.disable.disabled = isCoordinator || a.failed || a.silent || (sim && sim.finished);
  el.repair.disabled = isCoordinator || (!a.failed && !a.silent);
}

// ---------- simulation finish ----------
function onFinished() {
  if (sim && !sim._saved) {
    const m = sim.computeMetrics();
    history.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      configKey: configKeyFor(sim.config.population, sim.config.load, sim.config.fault),
      population: sim.config.population,
      load: sim.config.load,
      fault: sim.config.fault ? { ...sim.config.fault } : null,
      seed: sim.config.seed,
      metrics: m,
    });
    saveHistory();
    sim._saved = true;
  }
  running = false;
  paused = false;
  setStatus(sim.outcome === 'completed' ? 'Complete' : 'Time limit', 'finished');
  syncButtons();
}

// ---------- rendering helpers ----------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (v, d = 1) => (typeof v === 'number' ? v.toFixed(d) : String(v));

function renderMetrics(m) {
  const rateTone = m.completionRate >= 90 ? 'green' : m.completionRate >= 60 ? 'amber' : 'red';
  const cards = [
    { label: 'Emergencies', value: m.created, sub: `${m.completed} resolved · ${m.pending + m.bidding + m.active} open`, tone: 'blue' },
    { label: 'Completion rate', value: `${fmt(m.completionRate)}%`, sub: 'resolved / created', tone: rateTone },
    { label: 'Avg response', value: `${fmt(m.avgResponseTime, 2)}s`, sub: `${m.respondedCount} responded`, tone: m.avgResponseTime > 10 ? 'amber' : 'green' },
    { label: 'Control messages', value: m.controlMessages, sub: `${m.messagesTotal} incl. heartbeats`, tone: 'violet' },
    { label: 'Utilization', value: `${fmt(m.utilization)}%`, sub: 'field agents busy', tone: m.utilization > 30 ? 'green' : 'amber' },
    { label: 'Failures / moved', value: `${m.failuresDetected}<span class="slash">/</span>${m.tasksReassigned}`, sub: 'seen / reassigned', tone: m.failuresDetected ? 'red' : 'green' },
  ];
  const chips = [
    ['Action failures', m.actionFailures, m.actionFailures > 0],
    ['Conflicts resolved', m.conflictsResolved, false],
    ['Invalid awards blocked', m.invalidAssignments, false],
    ['Reroutes', m.replans, false],
    ['Escalations', m.escalations, m.escalations > 0],
    ['Resupplies', `${m.resupplyDelivered}/${m.resupplyRequests}`, false],
    ['Abandoned', m.abandonedTasks, m.abandonedTasks > 0],
    ['Blocked roads', m.roadsBlocked, m.roadsBlocked > 0],
    ['Avg completion', `${fmt(m.avgCompletionTime, 1)}s`, false],
  ];
  el.metrics.innerHTML = cards.map((c) => `
    <div class="kpi tone-${c.tone}">
      <div class="kpi-label">${c.label}</div>
      <div class="kpi-value">${c.value}</div>
      <div class="kpi-sub">${c.sub}</div>
    </div>`).join('') + `
    <div class="chips">
      ${chips.map(([label, val, alert]) => `<span class="chip ${alert ? 'alert' : ''}">${label} <b>${val}</b></span>`).join('')}
    </div>`;
}

function renderAgents(m) {
  if (!sim) { el.agentList.innerHTML = ''; return; }
  el.agentList.innerHTML = sim.agents.map((a) => {
    const color = ROLE_SPECS[a.role].color;
    const dead = a.failed || a.silent;
    const util = a.role === 'coordinator' ? 100 : (m.utilizationByAgent[a.id] ?? 0);
    let resHtml = '';
    if (a.role === 'firefighter') {
      const f = a.water / 100;
      resHtml = `<div class="agent-res"><div class="mini-bar"><i style="width:${f * 100}%;background:${f > 0.35 ? '#3ddc97' : f > 0.15 ? '#ffb020' : '#ff5a5a'}"></i></div><span>${a.water.toFixed(0)}/100</span></div>`;
    } else if (a.role === 'medical') {
      const f = a.supplies / 8;
      resHtml = `<div class="agent-res"><div class="mini-bar"><i style="width:${f * 100}%;background:${f > 0.35 ? '#3ddc97' : f > 0.15 ? '#ffb020' : '#ff5a5a'}"></i></div><span>${a.supplies.toFixed(1)}/8</span></div>`;
    } else if (a.role === 'logistics' && a.resupplyReq) {
      resHtml = `<div class="agent-sub">Delivering ${a.resupplyReq.id} → ${a.resupplyReq.agentId}</div>`;
    }
    const stateLabel = a.silent ? 'disabled' : a.state;
    return `<div class="agent-row ${selectedId === a.id ? 'selected' : ''} ${dead ? 'dead' : ''}" data-id="${a.id}">
      <span class="agent-dot" style="background:${color};color:${color}"></span>
      <div class="agent-main">
        <div class="agent-top"><b>${a.id}</b><span class="agent-role">${a.label}</span><span class="badge b-${stateLabel}">${stateLabel}</span></div>
        <div class="agent-sub">${a.taskId ? `Task ${a.taskId}` : 'No task'} · ${esc(a.lastDecision || 'awaiting orders')}</div>
        ${resHtml}
      </div>
      <div class="agent-util"><span>${a.role === 'coordinator' ? '—' : `${util.toFixed(0)}%`}</span><div class="mini-bar"><i style="width:${a.role === 'coordinator' ? 0 : util}%;background:${color}"></i></div></div>
    </div>`;
  }).join('');
}

el.agentList.addEventListener('click', (e) => {
  const row = e.target.closest('.agent-row');
  if (row && row.dataset.id) selectAgent(row.dataset.id);
});

function renderHistory(m) {
  const key = configKeyFor(sim.config.population, sim.config.load, sim.config.fault);
  const preset = EXPERIMENT_CONFIGS[key];
  const runs = history.filter((r) => r.configKey === key);
  const rowsDef = [
    ['completionRate', 'Completion (%)', 'higher', 1],
    ['avgResponseTime', 'Avg response (s)', 'lower', 2],
    ['avgCompletionTime', 'Avg completion (s)', 'lower', 1],
    ['controlMessages', 'Control messages', 'neutral', 1],
    ['utilization', 'Utilization (%)', 'higher', 1],
    ['tasksReassigned', 'Tasks reassigned', 'neutral', 1],
    ['failuresDetected', 'Failures detected', 'neutral', 1],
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
    return `<tr>
      <td>${label}</td>
      <td><b>${fmt(cur, dec)}</b></td>
      <td>${fmt(avg, dec)} (n=${runs.length})</td>
      <td class="${cls}">${sign}${fmt(delta, dec)}</td>
    </tr>`;
  }).join('');
  el.historyNote.innerHTML = `<b style="color:#c3cde2">${preset ? preset.label : 'Custom configuration'}</b><br>Stored runs for this configuration: ${runs.length} · total saved runs: ${history.length}. Finished runs save automatically and stay after Reset. Use “Run 5 trials” in the dock to add five seeded repetitions.`;
}

function drawChart(m) {
  const canvas = el.chart;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || 280;
  const h = canvas.clientHeight || 158;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const snaps = sim ? [...sim.snapshots, { t: m.t, created: m.created, completed: m.completed }] : [];
  const padL = 24, padR = 10, padT = 12, padB = 20;
  const xMax = Math.max(70, sim ? sim.config.spawnEnd + 15 : 70, ...snaps.map((s) => s.t));
  const yMax = Math.max(4, Math.ceil(Math.max(1, ...snaps.map((s) => s.created)) / 4) * 4);
  const X = (t) => padL + (t / xMax) * (w - padL - padR);
  const Y = (v) => padT + (1 - v / yMax) * (h - padT - padB);

  // grid + y labels
  ctx.font = '9px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const v = (yMax / 4) * i;
    const y = Y(v);
    ctx.strokeStyle = i === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillStyle = '#5d6a86';
    ctx.fillText(String(v), padL - 6, y + 1);
  }
  // x labels
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let i = 0; i <= 4; i++) {
    const t = (xMax / 4) * i;
    ctx.fillStyle = '#5d6a86';
    ctx.fillText(`${Math.round(t)}s`, X(t), h - 14);
  }

  const smoothLine = (pts) => {
    ctx.beginPath();
    pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
  };

  // completed area fill
  if (snaps.length) {
    const pts = snaps.map((s) => ({ x: X(s.t), y: Y(s.completed) }));
    ctx.save();
    const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
    grad.addColorStop(0, 'rgba(61,220,151,0.28)');
    grad.addColorStop(1, 'rgba(61,220,151,0)');
    ctx.beginPath();
    ctx.moveTo(pts[0].x, h - padB);
    pts.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(pts[pts.length - 1].x, h - padB);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
  }

  const stroke = (pts, color, width, dashed) => {
    if (!pts.length) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.setLineDash(dashed ? [4, 3] : []);
    smoothLine(pts);
    ctx.stroke();
    ctx.setLineDash([]);
  };

  // created
  stroke(snaps.map((s) => ({ x: X(s.t), y: Y(s.created) })), '#ffb020', 2, false);
  // completed
  stroke(snaps.map((s) => ({ x: X(s.t), y: Y(s.completed) })), '#3ddc97', 2, false);
  // open (created - completed)
  stroke(snaps.map((s) => ({ x: X(s.t), y: Y(s.created - s.completed) })), '#ff6b6b', 1.5, true);

  if (snaps.length) {
    const last = snaps[snaps.length - 1];
    // glowing end dots
    for (const [key, color] of [['completed', '#3ddc97'], ['created', '#ffb020']]) {
      const x = X(last.t), y = Y(last[key]);
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = 8;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  }
}

function updateLog() {
  if (!sim) { el.log.innerHTML = ''; if (el.logCount) el.logCount.textContent = ''; return; }
  const filter = el.logFilter.value;
  const lines = sim.log.filter((l) => filter === 'all' || l.kind === filter);
  const show = lines.slice(-180);
  const lastSeq = lines.length ? lines[lines.length - 1].seq : 0;
  if (el.logCount) el.logCount.textContent = `${lines.length} entries`;
  if (lastSeq === lastLogSeq && el.log.childElementCount === show.length) return;
  lastLogSeq = lastSeq;
  el.log.innerHTML = show.map((l) => `
    <div class="log-line k-${l.kind}">
      <span class="log-time">${l.t.toFixed(1)}s</span>
      <span class="log-kind">${l.kind}</span>
      <span class="log-text"><b>${esc(l.actor)}</b> ${esc(l.text)}</span>
    </div>`).join('');
  el.log.scrollTop = el.log.scrollHeight;
}

function updateUI() {
  if (!sim) return;
  const m = sim.computeMetrics();
  el.time.textContent = m.t.toFixed(1);
  const tag = m.outcome === 'completed' ? 'completed' : m.outcome === 'timeout' ? 'timeout' : m.outcome === 'ready' ? '' : 'running';
  el.outcome.textContent = m.outcome === 'ready' ? 'idle' : m.outcome;
  el.outcome.className = `outcome-tag ${tag}`;
  // run progress: generation phase then drain
  const spawnEnd = sim.config.spawnEnd;
  const frac = Math.min(1, m.t / spawnEnd);
  el.runProgress.style.width = `${frac * 100}%`;
  el.runTrack.classList.toggle('drain', m.t >= spawnEnd);

  renderMetrics(m);
  if (activeTab === 'agents') renderAgents(m);
  if (activeTab === 'compare') renderHistory(m);
  if (activeTab === 'log') updateLog();
  drawChart(m);
  renderSelection();
  syncButtons();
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
