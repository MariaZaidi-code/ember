// EMBER UI controller — wires the EMBER interface to the real simulation engine.
import './ember.css';
import { Simulation, PRIORITY_NAME } from '../sim/engine.js';
import {
  ROLE_SPECS, PHASE_LABEL, INCIDENT_SPECS, LOAD_SPECS, SITES, FACILITIES, SEEDS, resourceRequired,
} from '../sim/config.js';
import { runTrial, summarize } from '../sim/experiments.js';
import recordedData from '../../results/experiment-results.json';
import { EmberScene, toWorld } from './scene.js';
import { VoiceController } from './voice.js';
import { PERSONALITIES, BUILDING_TYPE_LABELS } from '../sim/livingCity.js';
import {
  SCENARIOS, scenarioByKey, scenarioKeyFor, scenarioLabel, runRecord, meanStd, historyFor,
  upsertRecord, fmt, esc, agentDestName, truncate, KEY_METRICS,
} from './logic.js';

const $ = (id) => document.getElementById(id);
const HISTORY_KEY = 'emberHistoryV2';
const EXP_KEY = 'emberExperimentsV2';
const STEP = 0.1;
const RECORDED_SUMMARY = recordedData.summary || [];
const SPEEDS = [1, 2, 4, 8];

const dom = {
  status: $('statusPill'), clock: $('clock'), config: $('configLabel'),
  overview: $('overview'), incidents: $('incidents'), incCount: $('incCount'),
  agents: $('agents'), agentCount: $('agentCount'), table: $('table'), histNote: $('histNote'),
  inspTitle: $('inspTitle'), inspBody: $('inspBody'), inspClose: $('inspClose'),
  feed: $('feed'), feedFilter: $('feedFilter'), feedCount: $('feedCount'),
  tabMessages: $('tabMessages'), tabEvents: $('tabEvents'),
  start: $('start'), step: $('step'), reset: $('reset'), speed: $('speed'),
  preset: $('preset'), load: $('load'), fault: $('fault'), seed: $('seed'),
  emergency: $('emergency'), blockroad: $('blockroad'), fail: $('fail'), recover: $('recover'),
  experiments: $('experiments'), batch: $('batch'), exportBtn: $('export'),
  labels: $('labels'), follow: $('follow'), viewReset: $('viewReset'), panel: $('panel'),
  modal: $('experiments-modal'), expTabs: $('expTabs'), expBody: $('expBody'), expClose: $('expClose'),
  toast: $('toast'),
  tabCommand: $('tabCommand'), tabCity: $('tabCity'), commandPanel: $('commandPanel'), cityPanel: $('cityPanel'),
  cityStats: $('cityStats'), cityCount: $('cityCount'), cityDistrict: $('cityDistrict'), cityActivity: $('cityActivity'),
  cityActivityList: $('cityActivityList'), citizenList: $('citizenList'), vehicleList: $('vehicleList'), districtNav: $('districtNav'),
  voiceBtn: $('voiceBtn'), voiceVol: $('voiceVol'), subtitle: $('subtitle'),
};

// ---------------------------------------------------------------- state
let sim = null;
let running = false;
let speed = 1;
let selection = null; // { type: 'agent' | 'incident', id }
let feedTab = 'messages';
let labelsOn = true;
let followIdx = -1;
let lastMsgId = 0;
let lastLogSeq = 0;
let lastRenderedMessageKey = '';
let lastRenderedLogSeq = -1;
let feedVersion = 0;
let messageLog = [];
let acc = 0;
let lastFrame = 0;
let lastUi = 0;
let lastInsp = 0;
let lastCityUi = 0;
let runSaved = false;
let histVersion = 0;
let history = loadJson(HISTORY_KEY, []);
let expRecords = loadJson(EXP_KEY, []);
let activeExpTab = 'exp1';
let expBusy = false;
let expStatus = {};
let leftTab = 'command';
let lastCityMsgId = 0;
let cityLog = [];
let subtitleUntil = 0;
const voice = new VoiceController();

const scene = new EmberScene($('scene'));
scene.onClick = (x, y) => onSceneClick(x, y);
scene.onOrbit = () => false;

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}
function saveJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage may be full or blocked */ }
}

// Avoid rebuilding panels every frame: replace DOM only when the HTML changed.
const htmlCache = {};
function setHTML(el, key, html) {
  if (htmlCache[key] === html) return false;
  htmlCache[key] = html;
  el.innerHTML = html;
  return true;
}

let toastTimer = null;
function toast(text) {
  dom.toast.textContent = text;
  dom.toast.style.opacity = 1;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { dom.toast.style.opacity = 0; }, 2600);
}

// ---------------------------------------------------------------- simulation lifecycle
function readConfig() {
  return {
    population: Number(dom.preset.value) || 8,
    load: dom.load.value,
    fault: dom.fault.checked ? { role: 'firefighter', index: 1, at: 25 } : null,
    seed: Number(dom.seed.value) || 101,
  };
}

function createSim() {
  const cfg = readConfig();
  sim = new Simulation({ ...cfg, maxTime: 190, spawnEnd: 65, city: true });
  scene.setCity(sim.city);
  running = false;
  acc = 0;
  runSaved = false;
  lastMsgId = 0;
  lastLogSeq = 0;
  lastCityMsgId = 0;
  messageLog = [];
  cityLog = [];
  feedVersion++;
  lastRenderedMessageKey = '';
  lastRenderedLogSeq = -1;
  selection = null;
  followIdx = -1;
  dom.follow.textContent = 'Follow truck';
  scene.setFollow(null);
  scene.setSelected(null);
  dom.start.textContent = 'Start';
  dom.feed.innerHTML = '';
  updateAll(true);
}

function persistHistory() {
  saveJson(HISTORY_KEY, history);
  saveJson(EXP_KEY, expRecords);
}

function finishRunIfNeeded() {
  if (!sim || !sim.finished || runSaved) return;
  runSaved = true;
  running = false;
  dom.start.textContent = 'Start';
  const rec = runRecord(sim, { source: 'live' });
  history = upsertRecord(history, rec);
  persistHistory();
  histVersion++;
  const m = rec.metrics;
  toast(`Run ${m.outcome}: ${m.completed}/${m.created} emergencies resolved · ${fmt(m.completionRate)}% complete`);
}

function advance(seconds) {
  if (!sim || sim.finished) return;
  let n = Math.max(1, Math.round(seconds / STEP));
  while (n-- > 0 && !sim.finished) sim.step(STEP);
  collectNewEvents(performance.now());
  finishRunIfNeeded();
}

// ---------------------------------------------------------------- events + messages collection
function collectNewEvents(now) {
  if (!sim) return;
  for (const m of sim.messages) {
    if (m.id <= lastMsgId) continue;
    lastMsgId = m.id;
    if (m.type === 'status') continue;
    messageLog.push(m);
    if (messageLog.length > 400) messageLog.shift();
    scene.onMessage(sim, m, now);
    if (['incident.new', 'award', 'support.request', 'agent.failed', 'road.blocked'].includes(m.type)) {
      announce(m.from, m.to, m.text, m.type, m.priority === 'high' || m.priority === 'critical' ? 'high' : 'normal');
    }
    feedVersion++;
  }
  if (sim.city) {
    for (const m of sim.city.messages) {
      if (m.id <= lastCityMsgId) continue;
      lastCityMsgId = m.id;
      const entry = { ...m, source: 'city' };
      cityLog.push(entry);
      if (cityLog.length > 240) cityLog.shift();
      messageLog.push(entry);
      if (messageLog.length > 420) messageLog.shift();
      const quiet = m.type === 'conversation' || (m.type === 'status' && m.id % 4 !== 0);
      if (!quiet) {
        scene.onMessage(sim, m, now);
        announce(m.from, m.to, m.text, m.type, m.priority);
      }
      feedVersion++;
    }
  }
  if (sim.log.length) {
    const last = sim.log[sim.log.length - 1];
    if (last.seq !== lastLogSeq) { lastLogSeq = last.seq; feedVersion++; }
  }
}

// Subtitle always shows the real message; speech is optional.
function announce(from, to, text, type, priority) {
  if (!sim || !text) return;
  const speaker = from === 'C-1' && sim.city ? 'Coordinator' : sim.actorName(from);
  dom.subtitle.innerHTML = `<b>${esc(speaker)}${to ? ` → ${esc(agentDestName(sim, to))}` : ''}</b>${esc(text)}`;
  dom.subtitle.hidden = false;
  subtitleUntil = performance.now() + 4800;
  if (voice.enabled) voice.speak(sim, { from, text, kind: type, priority });
}

// ---------------------------------------------------------------- DOM rendering
function phaseClass(phase, failed) {
  if (failed) return 'bad';
  if (['EXECUTING', 'MOVING', 'ASSIGNED', 'NEGOTIATING', 'PLANNING', 'RECOVERING'].includes(phase)) return 'busy';
  if (['IDLE', 'OBSERVING', 'WAITING'].includes(phase)) return 'idle';
  return '';
}
function incidentBullet(status) {
  if (status === 'completed') return 'dim';
  return 'amber';
}
function incidentTypeClass(type) {
  return type === 'rescue' ? 'rescue' : type === 'medical' ? 'medical' : 'fire';
}
function nearestPlace(pos) {
  let best = null, bestD = Infinity;
  for (const p of [...SITES, ...FACILITIES]) {
    const d = Math.hypot(p.x - pos.x, p.z - pos.z);
    if (d < bestD) { bestD = d; best = p; }
  }
  if (!best) return 'City';
  return bestD < 9 ? `at ${best.name}` : 'between sites';
}

function renderOverview() {
  if (!sim) return;
  const m = sim.computeMetrics();
  const online = sim.agents.filter((a) => !a.failed && !a.silent).length;
  const open = m.created - m.completed;
  const card = (value, label, cls = '') => `<div class="stat"><b class="${cls}">${value}</b><span>${label}</span></div>`;
  setHTML(dom.overview, 'overview', [
    card(`${online}/${sim.agents.length}`, 'Active agents', online < sim.agents.length ? 'red' : 'green'),
    card(open, 'Open emergencies', open ? 'amber' : ''),
    card(`${fmt(m.completionRate)}%`, `Completion · ${m.completed}/${m.created}`, m.completionRate >= 100 ? 'green' : 'cyan'),
    card(`${fmt(m.avgResponseTime, 2)}s`, 'Avg response time', 'cyan'),
    card(m.controlMessages, `Messages · ${m.messagesTotal} total`, ''),
    card(`${fmt(m.utilization)}%`, 'Agent utilization', 'amber'),
    card(`${m.failuresDetected}/${m.recoveries}`, 'Failures / recovered', m.failuresDetected ? 'red' : ''),
    card(m.tasksReassigned, 'Tasks reassigned', m.tasksReassigned ? 'amber' : ''),
  ].join(''));
  const clockText = `${fmt(sim.t)} / ${sim.config.maxTime} s`;
  if (dom.clock.textContent !== clockText) dom.clock.textContent = clockText;
  const configText = `${sim.config.population} agents · ${LOAD_SPECS[sim.config.load]?.label || sim.config.load}${sim.config.fault ? ' · fault' : ''}`;
  if (dom.config.textContent !== configText) dom.config.textContent = configText;
  let state = 'ready';
  if (sim.finished) state = 'finished';
  else if (running) state = 'running';
  else if (sim.t > 0) state = 'paused';
  const text = sim.finished ? (sim.outcome === 'timeout' ? 'TIMEOUT' : 'COMPLETE') : running ? 'RUNNING' : sim.t > 0 ? 'PAUSED' : 'READY';
  if (dom.status.textContent !== text) {
    dom.status.textContent = text;
    dom.status.dataset.state = state;
  }
}

function renderIncidents() {
  if (!sim) return;
  const open = sim.incidents.filter((i) => i.status !== 'completed').sort((a, b) => b.priority - a.priority || b.createdAt - a.createdAt);
  const done = sim.incidents.filter((i) => i.status === 'completed').slice(-6).reverse();
  dom.incCount.textContent = `${open.length} open · ${sim.incidents.length} total`;
  if (!sim.incidents.length) {
    setHTML(dom.incidents, 'incidents', '<div class="empty">No emergencies yet. Start the run, press “+ Emergency”, or click a building in the city.</div>');
    return;
  }
  const row = (inc) => {
    const spec = INCIDENT_SPECS[inc.type];
    const units = inc.units.map((id) => sim.agentById(id)?.id).filter(Boolean).join(', ');
    const pct = Math.round(Math.min(1, inc.workDone / Math.max(1, inc.workRequired)) * 100);
    const sel = selection && selection.type === 'incident' && selection.id === inc.id ? ' selected' : '';
    return `<div class="inc${sel}" data-incident="${esc(inc.id)}">
      <div class="bullet ${incidentBullet(inc.status)}"></div>
      <div class="inc-body">
        <b><span class="tag ${esc(inc.status)}">${esc(inc.status)}</span>${esc(inc.id)} · ${esc(spec.label)}</b>
        <small>${esc(inc.siteName)} · sev ${inc.severity} · pri ${fmt(inc.priority)}${units ? ` · ${esc(units)}` : ' · unassigned'} · ${pct}%</small>
      </div>
    </div>`;
  };
  setHTML(dom.incidents, 'incidents', open.map(row).join('') + (done.length ? `<div class="note">Recently completed</div>${done.map(row).join('')}` : ''));
}

function renderAgents() {
  if (!sim) return;
  const online = sim.agents.filter((a) => !a.failed && !a.silent).length;
  dom.agentCount.textContent = `${online}/${sim.agents.length} active`;
  const m = sim.computeMetrics();
  setHTML(dom.agents, 'agents', sim.agents.map((a) => {
    const util = m.utilizationByAgent?.[a.id] ?? 0;
    const offline = a.failed || a.silent;
    const sel = selection && selection.type === 'agent' && selection.id === a.id ? ' selected' : '';
    const stateCls = phaseClass(a.phase, offline);
    const ico = a.role === 'firefighter' ? 'F' : a.role === 'rescue' ? 'R' : a.role === 'medical' ? 'M' : 'C';
    const res = a.role === 'firefighter' ? `water ${Math.round(a.water)}%` : a.role === 'medical' ? `supplies ${Math.round(a.supplies)}` : a.role === 'coordinator' ? 'coordination' : 'rescue gear';
    const task = offline ? (a.silent ? 'silent · timeout' : 'failed · offline') : a.taskId ? `task ${a.taskId}` : a.state;
    const barCls = a.role === 'firefighter' ? (a.water < 35 ? 'mini low' : 'mini') : 'mini';
    const barPct = a.role === 'firefighter' ? a.water : a.role === 'medical' ? (a.supplies / 8) * 100 : util;
    return `<div class="agent${sel}" data-agent="${esc(a.id)}">
      <div class="ico ${a.role}">${ico}</div>
      <div class="amain">
        <b>${esc(a.id)} · ${esc(ROLE_SPECS[a.role]?.label || a.role)}</b>
        <small>${esc(task)} · ${esc(res)} · util ${fmt(util)}%</small>
        <div class="${barCls}"><i style="width:${Math.max(2, Math.min(100, barPct))}%"></i></div>
      </div>
      <span class="state ${stateCls}">${esc(offline ? 'OFFLINE' : (PHASE_LABEL[a.phase] || a.phase).toUpperCase())}</span>
    </div>`;
  }).join(''));
}

function districtOfPos(city, pos) {
  let best = city.layout.districts[0], bestD = Infinity;
  for (const d of city.layout.districts) {
    const dist = Math.hypot(d.center.x - pos.x, d.center.z - pos.z);
    if (dist < bestD) { bestD = dist; best = d; }
  }
  return best;
}
function buildingName(city, id) {
  return city.buildingById.get(id)?.name || (id ? id : '—');
}
const ACTIVITY_TEXT = {
  at_home: 'At home', working: 'At work', walking: 'Walking', commuting: 'Commuting', returning: 'Heading home',
  talking: 'Talking', driving: 'Driving', evacuating: 'Evacuating', sheltering: 'Sheltering', seeking_help: 'Needs help',
  curious_watching: 'Watching from a distance', helping: 'Helping others', alerting: 'Alerting others', relaxing: 'Relaxing', idle: 'Idle',
};

function renderCityPanel() {
  if (!sim || !sim.city || leftTab !== 'city') return;
  const city = sim.city;
  const cs = city.computeStats();
  dom.cityCount.textContent = `${cs.population} citizens · ${cs.vehicles} cars`;
  const card = (value, label, cls = '') => `<div class="stat"><b class="${cls}">${value}</b><span>${label}</span></div>`;
  const onFoot = cs.population - (cs.byActivity.driving || 0);
  setHTML(dom.cityStats, 'cityStats', [
    card(cs.population, 'Citizens', 'cyan'),
    card(onFoot, 'On foot / indoors', ''),
    card(cs.byActivity.driving || 0, 'Driving', ''),
    card(cs.conversationsActive || 0, `Talking · ${cs.conversationsStarted} chats`),
    card((cs.byActivity.evacuating || 0) + (cs.byActivity.sheltering || 0), `Evac + shelter · ${cs.evacuations} moves`, 'amber'),
    card(cs.rescued, 'Rescued', cs.rescued ? 'green' : ''),
    card(`${cs.carTripsCompleted}/${cs.carTrips}`, 'Car trips done', ''),
    card(cs.alerts, `Citizen alerts · ${cs.warnings} warnings`, cs.alerts ? 'amber' : ''),
  ].join(''));

  if (!htmlCache.districtNav) {
    setHTML(dom.districtNav, 'districtNav', city.layout.districts.map((d) => `<button data-district="${esc(d.id)}"><i style="background:${d.color}"></i>${esc(d.name)}</button>`).join('') + '<button data-district="all">Whole city</button>');
  }

  const wantD = dom.cityDistrict.value;
  const wantA = dom.cityActivity.value;
  const ofDistrict = (pos) => wantD === 'all' || districtOfPos(city, pos).id === wantD;
  const activityRows = cityLog.filter((m) => m.type !== 'conversation' && (m.type !== 'status' || m.id % 4 === 0)).slice(-26).reverse();
  setHTML(dom.cityActivityList, 'cityActivity', activityRows.length ? activityRows.map((m) => {
    const isCit = /^C-\d+$/.test(m.from);
    const isVeh = /^CAR-\d+$/.test(m.from);
    const level = m.type === 'alert' || m.type === 'request' || m.type === 'warning' ? 'critical' : m.type === 'response' ? 'high' : 'normal';
    return `<div class="feed" ${isCit ? `data-citizen="${esc(m.from)}"` : isVeh ? `data-vehicle="${esc(m.from)}"` : ''}>
      <div class="bullet ${level}"></div>
      <div class="fmain"><b><time>${fmt(m.t)}s</time>${esc(sim.actorName(m.from))} → ${esc(agentDestName(sim, m.to))}<span class="ftag kind">${esc(m.type)}</span></b><small>${esc(m.text)}</small></div>
    </div>`;
  }).join('') : '<div class="empty">No city transmissions yet. Start the run to watch citizens report smoke, ask for help and receive warnings.</div>');

  const order = { seeking_help: 0, evacuating: 1, talking: 2, driving: 3, curious_watching: 4, helping: 5, alerting: 6 };
  const citizens = city.citizens
    .filter((c) => ofDistrict(c.pos) && (wantA === 'all' || c.activity === wantA || (wantA === 'walking' && c.mode === 'walk' && c.path.length > 0 && c.activity !== 'talking')))
    .slice().sort((a, b) => (order[a.activity] ?? 9) - (order[b.activity] ?? 9) || a.id.localeCompare(b.id));
  setHTML(dom.citizenList, 'citizenList', citizens.length ? citizens.slice(0, 46).map((c) => {
    const prof = PERSONALITIES[c.personality] || { label: c.personality, color: '#9bb0c3' };
    const sel = selection && selection.type === 'citizen' && selection.id === c.id ? ' selected' : '';
    const cls = c.activity === 'seeking_help' ? 'bad' : ['evacuating', 'sheltering'].includes(c.activity) ? 'ok' : '';
    return `<div class="crow${sel}" data-citizen="${esc(c.id)}">
      <span class="dot" style="background:${prof.color}">${esc(prof.label[0])}</span>
      <div class="cmain"><b>${esc(c.id)} · ${esc(c.name)}</b><small>${esc(prof.label)} · ${esc(c.activityLabel)}</small></div>
      <span class="cstate ${cls}">${esc(ACTIVITY_TEXT[c.activity] || c.activity)}</span>
    </div>`;
  }).join('') : '<div class="empty">No citizens match this filter right now.</div>');

  const vehicles = city.vehicles.filter((v) => ofDistrict(v.pos));
  setHTML(dom.vehicleList, 'vehicleList', vehicles.map((v) => {
    const d = city.citizenById.get(v.driverId);
    const sel = selection && selection.type === 'vehicle' && selection.id === v.id ? ' selected' : '';
    const cls = v.state === 'driving' ? 'ok' : '';
    const info = v.state === 'driving' ? `${d ? d.name : 'Driver'} → ${d?.destination?.label || 'destination'} · ${fmt(v.speed)} m/s` : (d ? `Parked · driver ${d.name}: ${ACTIVITY_TEXT[d.activity] || d.activity}` : 'Parked');
    return `<div class="crow${sel}" data-vehicle="${esc(v.id)}">
      <span class="dot" style="background:#${(v.color ?? 0x3d6ea8).toString(16).padStart(6, '0')}">${v.id.slice(-1)}</span>
      <div class="cmain"><b>${esc(v.id)}${d ? ` · ${esc(d.name)}` : ''}</b><small>${esc(info)}</small></div>
      <span class="cstate ${cls}">${esc(v.state)}</span>
    </div>`;
  }).join(''));
}

function renderHistoryTable() {
  if (!sim) return;
  const m = sim.computeMetrics();
  const cols = [['completionRate', 0], ['avgResponseTime', 1], ['controlMessages', 0], ['utilization', 0]];
  let html = '<tr><th>Run</th><th>Done %</th><th>Resp s</th><th>Msgs</th><th>Util %</th></tr>';
  html += `<tr><td>Now</td>${cols.map(([k, d]) => `<td>${fmt(m[k], d)}</td>`).join('')}</tr>`;
  const keys = [...SCENARIOS.map((s) => s.key), 'custom'];
  for (const key of keys) {
    const rows = historyFor(history, key);
    if (!rows.length) continue;
    html += `<tr><td>${esc(scenarioLabel(key))} (${rows.length})</td>${cols.map(([k, d]) => {
      const s = meanStd(rows, k);
      return `<td>${fmt(s.mean, d)}±${fmt(s.std, d)}</td>`;
    }).join('')}</tr>`;
  }
  setHTML(dom.table, 'table', html);
  const total = history.length + expRecords.length;
  dom.histNote.textContent = `${history.length} finished run(s) and ${expRecords.length} experiment trial(s) saved. History survives Reset.`;
  void total;
}

function renderInspector() {
  if (!sim) return;
  if (!selection) {
    if (dom.inspTitle.textContent !== 'Inspector') dom.inspTitle.textContent = 'Inspector';
    dom.inspClose.hidden = true;
    setHTML(dom.inspBody, 'inspBody', '<div class="empty">Click an agent or an emergency marker in the city, or a row in the lists, to inspect its state, decisions and messages.</div>');
    return;
  }
  dom.inspClose.hidden = false;
  if (selection.type === 'agent') {
    const a = sim.agentById(selection.id);
    if (!a) { selection = null; return renderInspector(); }
    const m = sim.computeMetrics();
    const offline = a.failed || a.silent;
    const available = !offline ? (a.taskId || ['en_route', 'working', 'refilling', 'restocking', 'waiting_resupply'].includes(a.state) ? 'Online · on assignment' : 'Online · available') : a.silent ? 'Unavailable · silent (no heartbeat)' : 'Unavailable · failed';
    const task = a.taskId ? sim.incidents.find((i) => i.id === a.taskId) : null;
    const comms = messageLog.filter((msg) => msg.from === a.id || msg.to === a.id).slice(-5).reverse();
    const decisions = a.decisions.slice(-5).reverse();
    const resource = a.role === 'firefighter'
      ? `<div class="insp-k">Water tank</div><div class="bar water"><i style="width:${a.water}%"></i></div><div class="insp-v">${fmt(a.water)} / 100</div>`
      : a.role === 'medical'
        ? `<div class="insp-k">Medical supplies</div><div class="bar"><i style="width:${(a.supplies / 8) * 100}%"></i></div><div class="insp-v">${fmt(a.supplies)} / 8</div>`
        : '';
    const actions = [];
    if (a.role !== 'coordinator') {
      if (!offline) actions.push(`<button data-act="disable" data-id="${esc(a.id)}">Disable agent</button>`);
      if (offline) actions.push(`<button data-act="repair" data-id="${esc(a.id)}">Repair agent</button>`);
      actions.push(`<button data-act="follow-agent" data-id="${esc(a.id)}">Follow</button>`);
    }
    if (dom.inspTitle.textContent !== `Agent inspector · ${a.id}`) dom.inspTitle.textContent = `Agent inspector · ${a.id}`;
    setHTML(dom.inspBody, 'inspBody', `
      <div class="insp-title"><span class="ico ${a.role}" style="width:20px;height:20px;font-size:8px">${a.role === 'firefighter' ? 'F' : a.role === 'rescue' ? 'R' : a.role === 'medical' ? 'M' : 'C'}</span>${esc(a.name)}</div>
      <div class="insp-sub">${esc(ROLE_SPECS[a.role]?.label || a.role)} · capability ${esc(a.capability || 'coordination')} · goal: respond to ${esc(a.capability || 'city')} emergencies and report to the coordinator</div>
      <div class="insp-grid">
        <div><span class="insp-k">Current phase</span><span class="insp-v">${esc(offline ? 'FAILED' : (PHASE_LABEL[a.phase] || a.phase))}</span></div>
        <div><span class="insp-k">Availability</span><span class="insp-v">${esc(available)}</span></div>
        <div><span class="insp-k">Assignment</span><span class="insp-v">${task ? esc(`${task.id} · ${INCIDENT_SPECS[task.type].label} at ${task.siteName}`) : 'None'}</span></div>
        <div><span class="insp-k">Utilization</span><span class="insp-v">${fmt(m.utilizationByAgent?.[a.id] ?? 0)}% of run time</span></div>
        <div><span class="insp-k">Position</span><span class="insp-v">x ${fmt(a.pos.x)}, z ${fmt(a.pos.z)}</span></div>
        <div><span class="insp-k">Location</span><span class="insp-v">${esc(nearestPlace(a.pos))}</span></div>
        <div class="full">${resource}</div>
      </div>
      <div class="insp-section">Current reasoning</div>
      <div>${esc(a.lastReason || 'No reasoning recorded yet.')}</div>
      <div class="insp-section">Recent decisions</div>
      ${decisions.length ? `<ul class="insp-list">${decisions.map((d) => `<li><time>${fmt(d.t)}s</time>${esc(d.text)}</li>`).join('')}</ul>` : '<div class="empty">No decisions yet.</div>'}
      <div class="insp-section">Recent communication</div>
      ${comms.length ? `<ul class="insp-list">${comms.map((c) => `<li><time>${fmt(c.t)}s</time>${esc(sim.actorName(c.from))} → ${esc(agentDestName(sim, c.to))}: ${esc(c.text)}</li>`).join('')}</ul>` : '<div class="empty">No messages yet.</div>'}
      <div class="insp-actions">${actions.join('')}</div>`);
    return;
  }
  const city = sim.city;
  if (city && selection.type === 'citizen') {
    const c = city.citizenById.get(selection.id);
    if (!c) { selection = null; return renderInspector(); }
    const prof = PERSONALITIES[c.personality] || { label: c.personality, color: '#9bb0c3', description: '' };
    const dist = districtOfPos(city, c.pos);
    const car = c.vehicleId ? city.vehicleById.get(c.vehicleId) : null;
    const rel = (c.relations || []).map((r) => {
      const o = city.citizenById.get(r.citizenId);
      return o ? `${o.name} (${r.type})` : null;
    }).filter(Boolean);
    const memories = (c.memory || []).slice(-6).reverse();
    const decisions = (c.decisions || []).slice(-6).reverse();
    const comms = cityLog.filter((m) => m.from === c.id || m.to === c.id).slice(-5).reverse();
    if (dom.inspTitle.textContent !== `Citizen inspector · ${c.id}`) dom.inspTitle.textContent = `Citizen inspector · ${c.id}`;
    setHTML(dom.inspBody, 'inspBody', `
      <div class="insp-title">${esc(c.name)} <span class="personality-tag" style="color:${prof.color}">${esc(prof.label)}</span></div>
      <div class="insp-sub">${esc(c.id)} · ${esc(c.profile?.description || prof.description || '')}</div>
      <div class="insp-grid">
        <div><span class="insp-k">Current activity</span><span class="insp-v">${esc(c.activityLabel)}</span></div>
        <div><span class="insp-k">Destination</span><span class="insp-v">${esc(c.destination?.label || 'None (staying here)')}</span></div>
        <div><span class="insp-k">Home</span><span class="insp-v">${esc(buildingName(city, c.homeId))}</span></div>
        <div><span class="insp-k">Workplace</span><span class="insp-v">${esc(buildingName(city, c.workId))}</span></div>
        <div><span class="insp-k">District</span><span class="insp-v">${esc(dist.name)}</span></div>
        <div><span class="insp-k">Movement</span><span class="insp-v">${esc(c.mode === 'walk' ? `On foot · ${fmt(c.baseSpeed)} m/s` : c.mode === 'driving' ? `Driving ${car ? car.id : ''}` : c.mode)}</span></div>
        <div class="full"><span class="insp-k">Emotional state</span>
          <div class="bar fire"><i style="width:${Math.round(c.emotion.fear)}%"></i></div><span class="insp-v">Fear ${Math.round(c.emotion.fear)} / 100 · calm ${Math.round(c.emotion.calm)}</span></div>
        <div class="full"><span class="insp-k">Emergency strategy</span><span class="insp-v">${esc(c.profile?.evacuation || '—')} · awareness ${c.profile?.awareness ?? '—'} m</span></div>
        <div class="full"><span class="insp-k">Relationships</span><span class="insp-v">${rel.length ? esc(rel.join(', ')) : 'No close contacts recorded'}</span></div>
      </div>
      <div class="insp-section">Latest decision</div>
      <div>${esc(c.decisions?.[c.decisions.length - 1]?.text || 'Following daily schedule')}</div>
      <div class="insp-section">Recent decisions</div>
      ${decisions.length ? `<ul class="insp-list">${decisions.map((d) => `<li><time>${fmt(d.t)}s</time>${esc(d.text)}</li>`).join('')}</ul>` : '<div class="empty">No decisions recorded yet.</div>'}
      <div class="insp-section">Memory of events</div>
      ${memories.length ? `<ul class="insp-list">${memories.map((mm) => `<li><time>${fmt(mm.t)}s</time>${esc(mm.text)}</li>`).join('')}</ul>` : '<div class="empty">Nothing memorable has happened yet.</div>'}
      <div class="insp-section">Communication</div>
      ${comms.length ? `<ul class="insp-list">${comms.map((m) => `<li><time>${fmt(m.t)}s</time>${esc(sim.actorName(m.from))} → ${esc(agentDestName(sim, m.to))}: ${esc(m.text)} <i>[${esc(m.type)} · ${esc(m.status)}]</i></li>`).join('')}</ul>` : '<div class="empty">No messages yet.</div>'}
      <div class="insp-actions">
        <button data-act="locate-citizen" data-id="${esc(c.id)}">Locate</button>
        ${car ? `<button data-act="select-vehicle" data-id="${esc(car.id)}">Vehicle ${esc(car.id)}</button>` : ''}
      </div>`);
    return;
  }
  if (city && selection.type === 'vehicle') {
    const v = city.vehicleById.get(selection.id);
    if (!v) { selection = null; return renderInspector(); }
    const d = city.citizenById.get(v.driverId);
    if (dom.inspTitle.textContent !== `Vehicle inspector · ${v.id}`) dom.inspTitle.textContent = `Vehicle inspector · ${v.id}`;
    setHTML(dom.inspBody, 'inspBody', `
      <div class="insp-title">${esc(v.id)} <span class="personality-tag" style="color:#7fe3f0">${esc(v.state)}</span></div>
      <div class="insp-sub">Civilian car · colour #${(v.color ?? 0).toString(16).padStart(6, '0')} · max ${fmt(v.maxSpeed)} m/s</div>
      <div class="insp-grid">
        <div><span class="insp-k">State</span><span class="insp-v">${esc(v.state)}</span></div>
        <div><span class="insp-k">Speed</span><span class="insp-v">${fmt(v.speed)} m/s</span></div>
        <div><span class="insp-k">Driver</span><span class="insp-v">${d ? esc(`${d.name} (${d.id})`) : 'None'}</span></div>
        <div><span class="insp-k">Intent</span><span class="insp-v">${esc(v.intent || (d ? ACTIVITY_TEXT[d.activity] || d.activity : '—'))}</span></div>
        <div><span class="insp-k">Target</span><span class="insp-v">${esc(d?.destination?.label || (v.state === 'parked' ? `Parked at ${buildingName(city, v.parkedAt)}` : '—'))}</span></div>
        <div><span class="insp-k">Road state</span><span class="insp-v">${v.waitSignal ? 'Waiting at red signal' : v.yielding ? 'Yielding to emergency vehicle' : v.yieldTimer > 0 ? 'Waiting in traffic' : v.state === 'driving' ? 'Moving' : 'Parked'}</span></div>
        <div><span class="insp-k">Trip</span><span class="insp-v">${v.tripCount || 0} trips · ${v.path.length} waypoints left</span></div>
        <div><span class="insp-k">Position</span><span class="insp-v">x ${fmt(v.pos.x)}, z ${fmt(v.pos.z)}</span></div>
      </div>
      <div class="insp-section">Driver activity</div>
      <div>${d ? esc(d.activityLabel) : 'No driver assigned'}</div>
      <div class="insp-actions">
        <button data-act="locate-vehicle" data-id="${esc(v.id)}">Locate</button>
        ${d ? `<button data-act="select-citizen" data-id="${esc(d.id)}">Driver ${esc(d.id)}</button>` : ''}
      </div>`);
    return;
  }
  if (city && selection.type === 'building') {
    const b = city.buildingById.get(selection.id);
    if (!b) { selection = null; return renderInspector(); }
    const dist = city.layout.districts.find((d) => d.id === b.district);
    const openInc = b.siteId ? sim.incidents.find((i) => i.siteId === b.siteId && i.status !== 'completed') : null;
    const atHome = city.citizens.filter((c) => c.homeId === b.id).length;
    const atWork = city.citizens.filter((c) => c.workId === b.id).length;
    const inside = city.citizens.filter((c) => c.atBuildingId === b.id && c.path.length === 0).length;
    if (dom.inspTitle.textContent !== `Building inspector · ${b.id}`) dom.inspTitle.textContent = `Building inspector · ${b.id}`;
    setHTML(dom.inspBody, 'inspBody', `
      <div class="insp-title">${esc(b.name)}</div>
      <div class="insp-sub">${esc(b.id)} · ${esc(BUILDING_TYPE_LABELS[b.type] || b.type)} · ${esc(dist?.name || b.district)} district</div>
      <div class="insp-grid">
        <div><span class="insp-k">District</span><span class="insp-v">${esc(dist?.name || b.district)}</span></div>
        <div><span class="insp-k">Fire risk</span><span class="insp-v">${esc(b.fireRisk)}</span></div>
        <div><span class="insp-k">Residents</span><span class="insp-v">${atHome}</span></div>
        <div><span class="insp-k">Workers</span><span class="insp-v">${atWork}</span></div>
        <div><span class="insp-k">Inside now</span><span class="insp-v">${inside}</span></div>
        <div><span class="insp-k">Height</span><span class="insp-v">${fmt(b.h)} m</span></div>
        <div class="full"><span class="insp-k">Emergency site</span><span class="insp-v">${b.siteId ? `Site ${esc(b.siteId)}${openInc ? ` · active incident ${esc(openInc.id)} (${esc(openInc.status)})` : ' · no active incident'}` : 'Not an emergency site'}</span></div>
      </div>
      <div class="insp-section">Incident</div>
      ${openInc ? `<div>${esc(openInc.id)} · ${esc(INCIDENT_SPECS[openInc.type].label)} · sev ${openInc.severity} · ${esc(openInc.status)}</div>` : '<div class="empty">This building has no open emergency.</div>'}
      <div class="insp-actions">
        <button data-act="locate-building" data-id="${esc(b.id)}">Locate</button>
        ${b.siteId && !openInc ? `<button data-act="report-building" data-id="${esc(b.id)}">Report emergency here</button>` : ''}
        ${selection ? '' : ''}
      </div>`);
    return;
  }

  // Incident inspector
  const inc = sim.incidents.find((i) => i.id === selection.id);
  if (!inc) { selection = null; return renderInspector(); }
  const spec = INCIDENT_SPECS[inc.type];
  const resp = inc.assignedAt != null ? `${fmt(inc.assignedAt - inc.createdAt, 2)} s` : '—';
  const comp = inc.completedAt != null ? `${fmt(inc.completedAt - inc.createdAt, 2)} s` : '—';
  const pct = Math.min(100, Math.round((inc.workDone / Math.max(1, inc.workRequired)) * 100));
  const resource = resourceRequired(inc.type, inc.workRequired);
  const units = inc.units.map((id) => sim.agentById(id)).filter(Boolean);
  const historyRows = inc.history.slice(-10).reverse();
  const latestDecision = historyRows.find((h) => /selected|award|Escalated|failed|returned/i.test(h.text))?.text || 'Awaiting Contract Net bids';
  if (dom.inspTitle.textContent !== `Incident inspector · ${inc.id}`) dom.inspTitle.textContent = `Incident inspector · ${inc.id}`;
  setHTML(dom.inspBody, 'inspBody', `
    <div class="insp-title"><span class="ico ${incidentTypeClass(inc.type)}" style="width:20px;height:20px;font-size:8px">${inc.type === 'fire' ? 'F' : inc.type === 'rescue' ? 'R' : 'M'}</span>${esc(inc.id)} · ${esc(spec.label)}</div>
    <div class="insp-sub">${esc(inc.siteName)} · ${esc(inc.buildingType)} building · created at ${fmt(inc.createdAt)} s</div>
    <div class="insp-grid">
      <div><span class="insp-k">Severity</span><span class="insp-v">${inc.severity} / 3</span></div>
      <div><span class="insp-k">Priority</span><span class="insp-v">${fmt(inc.priority)}</span></div>
      <div><span class="insp-k">Status</span><span class="insp-v">${esc(inc.status)}</span></div>
      <div><span class="insp-k">Response time</span><span class="insp-v">${resp}</span></div>
      <div><span class="insp-k">Completion time</span><span class="insp-v">${comp}</span></div>
      <div><span class="insp-k">Units needed</span><span class="insp-v">${inc.units.length} / ${inc.needUnits}</span></div>
      <div class="full"><span class="insp-k">Task progress · ${esc(spec.label)}</span><div class="bar ${inc.type === 'fire' ? 'fire' : ''}"><i style="width:${pct}%"></i></div><span class="insp-v">${fmt(inc.workDone)} / ${fmt(inc.workRequired)} work · ${pct}%</span></div>
      <div class="full"><span class="insp-k">Required resources</span><span class="insp-v">${resource ? `${resource} ${spec.resource}` : 'Rescue equipment only'}</span></div>
      <div class="full"><span class="insp-k">Assigned agents</span><span class="insp-v">${units.length ? units.map((u) => `${u.id} (${u.name})`).join(', ') : 'None yet'}</span></div>
    </div>
    <div class="insp-section">Decision rationale</div>
    <div>${esc(latestDecision)}</div>
    <div class="insp-section">Task history</div>
    <ul class="insp-list">${historyRows.map((h) => `<li><time>${fmt(h.t)}s</time>${esc(h.text)}</li>`).join('')}</ul>`);
}

function renderFeed(force = false) {
  if (!sim) return;
  const city = sim.city;
  const filter = dom.feedFilter.value;
  let html = '';
  let count = 0;
  if (feedTab === 'messages') {
    const match = {
      all: () => true,
      message: (m) => m.source !== 'city',
      city: (m) => m.source === 'city',
      conversation: (m) => m.type === 'conversation',
      alert: (m) => ['alert', 'warning', 'request', 'response'].includes(m.type) && (m.source === 'city' || m.priority === 'critical' || m.priority === 'high'),
      task: (m) => ['award', 'award.accepted', 'task.complete', 'task.failed', 'resupply.delivered', 'resupply.completed'].includes(m.type),
      decision: (m) => ['cfp', 'proposal', 'award', 'refuse'].includes(m.type),
      recovery: (m) => ['agent.failed', 'agent.recovered'].includes(m.type),
      env: (m) => ['incident.new', 'road.blocked'].includes(m.type),
      support: (m) => m.type === 'support.request',
    }[filter];
    const list = match ? messageLog.filter(match) : [];
    const shown = list.slice(-90).reverse();
    count = list.length;
    const liveCity = new Map((city?.messages || []).map((x) => [x.id, x]));
    html = shown.map((entry) => {
      // City entries keep a snapshot for the log; show the live delivery / ack status.
      const m = entry.source === 'city' ? { ...entry, ...(liveCity.get(entry.id) || {}) } : entry;
      const pr = PRIORITY_NAME[m.priority] || 'normal';
      const fromAgent = sim.agentById(m.from);
      const toAgent = sim.agentById(m.to);
      const citizenAttr = (id) => (city && city.citizenById.has(id) ? `data-citizen="${esc(id)}"` : '');
      const cityState = m.source === 'city' ? `<span class="ftag kind">${esc(m.status || 'sent')}${m.status === 'delivered' && m.ackComplete ? ' ✓ ack' : m.ackBy && m.status === 'delivered' ? ' · ack by coord' : ''}</span>` : '';
      return `<div class="feed" ${fromAgent ? `data-agent="${esc(m.from)}"` : citizenAttr(m.from)} ${toAgent ? `data-agent="${esc(m.to)}"` : citizenAttr(m.to)} ${m.incidentId ? `data-incident="${esc(m.incidentId)}"` : ''} title="${esc(m.text)}">
        <div class="bullet ${pr}"></div>
        <div class="fmain">
          <b><time>${fmt(m.t)}s</time>${esc(sim.actorName(m.from))} → ${esc(agentDestName(sim, m.to))}<span class="ftag kind">${esc(m.type)}</span><span class="ftag ${pr}">${pr}</span>${cityState}</b>
          <small>${esc(m.text)}${m.incidentId ? ` · ${esc(m.incidentId)}` : ''}${m.delay != null ? ` · delay ${fmt(m.delay, 2)}s` : ''}</small>
        </div>
      </div>`;
    }).join('');
    if (!shown.length) html = `<div class="empty">${match ? 'No messages in this filter yet. Start the simulation to watch agents bid, negotiate and report.' : 'This filter applies to the Event log tab.'}</div>`;
  } else {
    const kindMap = { emergency: 'event', citylog: 'city' };
    const want = kindMap[filter] || filter;
    const list = sim.log.filter((e) => filter === 'all' || e.kind === want);
    const shown = list.slice(-120).reverse();
    count = list.length;
    html = shown.map((e) => {
      const actorAgent = sim.agentById(e.actor);
      const actorCit = city && city.citizenById.has(e.actor) ? `data-citizen="${esc(e.actor)}"` : '';
      return `<div class="feed" ${actorAgent ? `data-agent="${esc(e.actor)}"` : actorCit}>
        <div class="bullet ${e.kind === 'failure' ? 'critical' : e.kind === 'recovery' ? 'high' : 'normal'}"></div>
        <div class="fmain">
          <b><time>${fmt(e.t)}s</time>${esc(sim.actorName(e.actor))}<span class="ftag kind">${esc(e.kind)}</span></b>
          <small>${esc(e.text)}</small>
        </div>
      </div>`;
    }).join('');
    if (!shown.length) html = '<div class="empty">No events in this filter yet.</div>';
  }
  dom.feed.innerHTML = html;
  dom.feedCount.textContent = `${count} ${feedTab === 'messages' ? 'messages' : 'events'}`;
  lastRenderedMessageKey = `${feedTab}|${filter}|${feedVersion}`;
  lastRenderedLogSeq = lastLogSeq;
  void force;
}

function updateAll(force = false) {
  renderOverview();
  renderIncidents();
  renderAgents();
  renderHistoryTable();
  renderCityPanel();
  renderInspector();
  renderFeed(force);
}

// ---------------------------------------------------------------- interactions
function selectAgent(id, fromScene = false) {
  const a = sim.agentById(id);
  if (!a) return;
  selection = { type: 'agent', id };
  scene.setSelected('agent', id);
  if (fromScene) scene.setFollow(null);
  renderAgents();
  renderIncidents();
  renderInspector();
  void fromScene;
}
function selectIncident(id) {
  if (!sim.incidents.some((i) => i.id === id)) return;
  selection = { type: 'incident', id };
  scene.setSelected('incident', id);
  renderAgents();
  renderIncidents();
  renderInspector();
}
function clearSelection() {
  selection = null;
  scene.setSelected(null);
  renderAgents();
  renderIncidents();
  renderInspector();
}

function selectCitizen(id) {
  if (!sim?.city?.citizenById.has(id)) return;
  selection = { type: 'citizen', id };
  scene.setSelected('citizen', id);
  renderInspector();
}
function selectVehicle(id) {
  if (!sim?.city?.vehicleById.has(id)) return;
  selection = { type: 'vehicle', id };
  scene.setSelected('vehicle', id);
  renderInspector();
}
function selectBuilding(id) {
  if (!sim?.city?.buildingById.has(id)) return;
  selection = { type: 'building', id };
  scene.setSelected('building', id);
  renderInspector();
}
function onSceneClick(x, y) {
  if (!sim) return;
  const res = scene.pick(x, y);
  if (res.pick) {
    const { type, id } = res.pick;
    if (type === 'agent') selectAgent(id, true);
    else if (type === 'incident') selectIncident(id);
    else if (type === 'citizen') selectCitizen(id);
    else if (type === 'vehicle') selectVehicle(id);
    else if (type === 'building') selectBuilding(id);
    return;
  }
  const top = scene.buildingAt(res.hit);
  if (top) selectBuilding(top.id);
}

function reportEmergency() {
  if (!sim) return;
  if (sim.finished) createSim();
  const id = sim.spawnIncident();
  if (!id) { toast('Every site already has an open emergency.'); return; }
  if (!running) advance(0.6); // deliver the incident report to the coordinator
  else collectNewEvents(performance.now());
  toast(`Emergency reported (${id}). The coordinator will run a Contract Net.`);
  updateAll();
}

function toggleStart() {
  if (!sim) return;
  if (sim.finished) createSim();
  if (sim.t === 0 && !running && messageLog.length === 0) {
    sim.logEvent('system', 'UI', 'Simulation started by operator');
  }
  running = !running;
  dom.start.textContent = running ? 'Pause' : 'Resume';
  if (!running) {
    // Manual pause: the run is not finished, so status must show PAUSED.
  }
  renderOverview();
}

function resetSim() {
  createSim();
  const cfg = readConfig();
  toast(`New run: ${cfg.population} agents, ${LOAD_SPECS[cfg.load]?.label || cfg.load}, seed ${cfg.seed}${cfg.fault ? ', fault at 25 s' : ''}`);
}

function toggleSpeed() {
  const i = SPEEDS.indexOf(speed);
  speed = SPEEDS[(i + 1) % SPEEDS.length];
  dom.speed.textContent = `${speed}×`;
}

function doFail() {
  if (!sim || sim.finished) return;
  const id = sim.triggerFailure();
  if (!id) { toast('No field agent is available to fail.'); return; }
  toast(`${id} stopped responding. The coordinator detects a silent agent after 3 s.`);
  collectNewEvents(performance.now());
  if (!running) updateAll();
}

function doRecover() {
  if (!sim) return;
  const offline = sim.agents.filter((a) => a.failed || a.silent);
  if (!offline.length) { toast('All agents are already online.'); return; }
  for (const a of offline) sim.repairAgent(a);
  collectNewEvents(performance.now());
  toast(`Repaired ${offline.map((a) => a.id).join(', ')}. They return to service.`);
  updateAll();
}

function doBlockRoad() {
  if (!sim || sim.finished) return;
  const edge = sim.blockRandomRoad();
  if (!edge) { toast('No road can be blocked right now.'); return; }
  toast(`Road blocked: ${edge.name}. Units recalculate their routes.`);
  if (!running) updateAll();
}

function doStep() {
  if (!sim || sim.finished || running) return;
  advance(1.0);
  updateAll(true);
}

function toggleLabels() {
  labelsOn = !labelsOn;
  scene.setLabels(labelsOn);
  dom.labels.classList.toggle('selected', labelsOn);
}

function cycleFollow() {
  if (!sim) return;
  const trucks = sim.agents.filter((a) => a.role === 'firefighter' && !a.failed && !a.silent);
  if (!trucks.length) { toast('No firefighter truck is available.'); return; }
  followIdx = (followIdx + 1) % (trucks.length + 1);
  if (followIdx === trucks.length) {
    followIdx = -1;
    scene.setFollow(null);
    dom.follow.textContent = 'Follow truck';
    toast('Camera back to city overview.');
  } else {
    const id = trucks[followIdx].id;
    scene.setFollow(id);
    dom.follow.textContent = `Following ${id}`;
  }
}

function doExport() {
  if (!sim) return;
  const payload = {
    exportedAt: new Date().toISOString(), config: sim.config, metrics: sim.computeMetrics(),
    city: sim.city ? {
      stats: sim.city.computeStats(),
      citizens: sim.city.citizens.map((c) => ({ id: c.id, name: c.name, personality: c.personality, activity: c.activity, activityLabel: c.activityLabel, emotion: c.emotion, memory: c.memory, decisions: c.decisions.slice(-10), homeId: c.homeId, workId: c.workId })),
      vehicles: sim.city.vehicles.map((v) => ({ id: v.id, state: v.state, driverId: v.driverId, pos: v.pos, target: v.target, intent: v.intent })),
      messages: sim.city.messages,
    } : null,
    log: sim.log, messages: sim.messages, incidents: sim.incidents.map((i) => ({ id: i.id, type: i.type, site: i.siteName, severity: i.severity, priority: i.priority, status: i.status, workRequired: i.workRequired, workDone: i.workDone, assignedTo: i.assignedTo, units: i.units, history: i.history })),
    history, experiments: expRecords,
  };
  download('ember-trace.json', JSON.stringify(payload, null, 1));
  const rows = [['source', 'configKey', 'population', 'load', 'seed', 'at', ...KEY_METRICS]];
  for (const r of history) rows.push(['run', r.configKey, r.population, r.load, r.seed, r.at, ...KEY_METRICS.map((k) => r.metrics[k] ?? '')]);
  for (const r of expRecords) rows.push(['experiment', r.configKey, r.population, r.load, r.seed, r.at || r.startedAt, ...KEY_METRICS.map((k) => r.metrics[k] ?? '')]);
  download('ember-history.csv', rows.map((r) => r.join(',')).join('\n') + '\n');
  toast('Exported ember-trace.json and ember-history.csv.');
}
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------- experiments
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function scenarioConfig(key) {
  const s = scenarioByKey(key);
  if (s) return s;
  const cfg = readConfig();
  return { key: 'custom', population: cfg.population, load: cfg.load, fault: cfg.fault, seeds: SEEDS, name: 'Custom configuration', label: `${cfg.population} agents, ${cfg.load} workload${cfg.fault ? ', fault at 25 s' : ''}` };
}

async function runTrials(key, reps) {
  if (expBusy) return;
  expBusy = true;
  const cfg = scenarioConfig(key);
  expStatus[key] = `Running ${reps} trial(s) for ${cfg.label}…`;
  renderExperiments();
  const results = [];
  try {
    for (let i = 0; i < reps; i++) {
      const seed = cfg.seeds[i % cfg.seeds.length];
      const t0 = performance.now();
      const rec = runTrial({ population: cfg.population, load: cfg.load, fault: cfg.fault, seed });
      results.push(rec);
      expRecords.push({
        configKey: cfg.key, scenario: cfg.key, source: 'experiment', population: cfg.population, load: cfg.load,
        fault: cfg.fault ? { ...cfg.fault } : null, seed, startedAt: rec.startedAt, at: new Date().toISOString(),
        metrics: rec.metrics, ms: Math.round(performance.now() - t0),
      });
      persistHistory();
      expStatus[key] = `Trial ${i + 1}/${reps} done (seed ${seed}: ${fmt(rec.metrics.completionRate)}% complete, ${fmt(rec.metrics.avgResponseTime, 2)}s response).`;
      renderExperiments();
      histVersion++;
      await sleep(10);
    }
    const s = summarize(results);
    expStatus[key] = `${reps} trial(s) stored. Mean completion ${fmt(s.mean.completionRate)}%, response ${fmt(s.mean.avgResponseTime, 2)}s, utilization ${fmt(s.mean.utilization)}%.`;
    toast(`Stored ${reps} experiment trial(s) for ${cfg.key === 'custom' ? 'the current configuration' : cfg.name}.`);
  } finally {
    expBusy = false;
    renderExperiments();
    updateAll();
  }
}

function openInCity(key) {
  const cfg = scenarioByKey(key);
  if (!cfg) { toast('Only named scenarios can open in the city.'); return; }
  dom.preset.value = String(cfg.population);
  dom.load.value = cfg.load;
  dom.fault.checked = Boolean(cfg.fault);
  dom.seed.value = String(cfg.seeds[0]);
  resetSim();
  dom.modal.classList.add('hidden');
  toast(`Opened ${cfg.name} in the city: ${cfg.population} agents, ${cfg.load} load${cfg.fault ? ', fault at 25 s' : ''}, seed ${cfg.seeds[0]}.`);
}

const COMPARE_ROWS = [
  ['Completion rate (%)', 'completionRate', 1],
  ['Avg response time (s)', 'avgResponseTime', 2],
  ['Avg completion time (s)', 'avgCompletionTime', 2],
  ['Control messages', 'controlMessages', 1],
  ['Agent utilization (%)', 'utilization', 1],
  ['Avg comm delay (s)', 'avgCommDelay', 2],
  ['Failures detected', 'failuresDetected', 1],
  ['Recoveries', 'recoveries', 1],
  ['Tasks reassigned', 'tasksReassigned', 1],
  ['Invalid awards blocked', 'invalidAssignments', 1],
  ['Escalations', 'escalations', 1],
];

function scenarioCard(key) {
  const cfg = scenarioByKey(key);
  if (!cfg) return '';
  const rec = RECORDED_SUMMARY.find((r) => r.key === key);
  const mine = expRecords.filter((r) => r.configKey === key);
  const busy = expBusy;
  const status = expStatus[key] || (mine.length ? `${mine.length} EMBER trial(s) stored in local history.` : 'No EMBER trials yet. The recorded batch comes from results/experiment-results.json.');
  let table = '<div class="tablewrap"><table><tr><th>Metric (mean ± sd)</th><th>Recorded batch</th><th>EMBER trials (this browser)</th></tr>';
  for (const [label, k, d] of COMPARE_ROWS) {
    const recCell = rec && rec[`${k}_mean`] != null ? `${fmt(rec[`${k}_mean`], d)} ± ${fmt(rec[`${k}_std`], d)}` : '—';
    const mineS = meanStd(mine, k);
    const mineCell = mineS.n ? `${fmt(mineS.mean, d)} ± ${fmt(mineS.std, d)}` : '—';
    table += `<tr><td>${label}</td><td>${recCell}</td><td>${mineCell}</td></tr>`;
  }
  table += '</table></div>';
  const trials = mine.slice().reverse();
  const detail = trials.length ? `<details class="note"><summary>Individual trials (${trials.length})</summary><div class="tablewrap"><table><tr><th>Seed</th><th>Done %</th><th>Resp s</th><th>Msgs</th><th>Util %</th><th>Fail/Rec</th><th>At</th></tr>${trials.slice(0, 25).map((r) => `<tr><td>${r.seed}</td><td>${fmt(r.metrics.completionRate)}</td><td>${fmt(r.metrics.avgResponseTime, 2)}</td><td>${fmt(r.metrics.controlMessages, 0)}</td><td>${fmt(r.metrics.utilization)}</td><td>${r.metrics.failuresDetected}/${r.metrics.recoveries}</td><td>${esc((r.at || '').slice(11, 19))}</td></tr>`).join('')}</table></div></details>` : '';
  return `<div class="exp-card" data-scenario="${esc(key)}">
    <h3>${esc(cfg.name)}</h3>
    <p>${esc(cfg.label)}</p>
    <div class="exp-meta">
      <span>${cfg.population} agents</span><span>${esc(LOAD_SPECS[cfg.load]?.label || cfg.load)}</span>
      <span>${cfg.fault ? 'fault at t = 25 s' : 'no injected fault'}</span><span>seeds ${cfg.seeds.join(', ')}</span>
      <span>${rec ? `recorded n = ${rec.runs}` : 'no recorded batch'}</span><span>EMBER n = ${mine.length}</span>
    </div>
    ${table}
    ${detail}
    <div class="exp-actions">
      <button data-exp="run1" data-key="${esc(key)}" ${busy ? 'disabled' : ''}>Run 1 trial</button>
      <button data-exp="run5" data-key="${esc(key)}" ${busy ? 'disabled' : ''}>Repeat 5 trials</button>
      <button data-exp="open" data-key="${esc(key)}">Open in city</button>
    </div>
    <div class="exp-status">${esc(status)}</div>
  </div>`;
}

function historyTable() {
  if (!expRecords.length) return '<div class="empty">No experiment trials stored yet. Run a trial from the Experiment 1, 2 or 3 tab. Trials are saved in this browser and survive Reset.</div>';
  const rows = expRecords.slice().reverse().slice(0, 100);
  return `<div class="tablewrap"><table>
    <tr><th>Scenario</th><th>Agents</th><th>Load</th><th>Seed</th><th>Done %</th><th>Resp s</th><th>Msgs</th><th>Util %</th><th>Fail/Rec</th><th>Saved at</th></tr>
    ${rows.map((r) => `<tr><td>${esc(scenarioLabel(r.configKey))}</td><td>${r.population}</td><td>${esc(r.load)}</td><td>${r.seed}</td><td>${fmt(r.metrics.completionRate)}</td><td>${fmt(r.metrics.avgResponseTime, 2)}</td><td>${fmt(r.metrics.controlMessages, 0)}</td><td>${fmt(r.metrics.utilization)}</td><td>${r.metrics.failuresDetected}/${r.metrics.recoveries}</td><td>${esc((r.at || r.startedAt || '').replace('T', ' ').slice(0, 19))}</td></tr>`).join('')}
  </table></div>
  <div class="exp-actions"><button data-exp="clear" ${expBusy ? 'disabled' : ''}>Clear stored experiment trials</button></div>`;
}

function renderExperiments() {
  const tabs = [
    ['exp1', 'Experiment 1 · Normal operation'],
    ['exp2', 'Experiment 2 · Failure & recovery'],
    ['exp3', 'Experiment 3 · Scalability 6/8/10/12'],
    ['history', `Stored trial history (${expRecords.length})`],
  ];
  dom.expTabs.innerHTML = tabs.map(([id, label]) => `<button class="exp-tab ${activeExpTab === id ? 'active' : ''}" data-tab="${id}">${esc(label)}</button>`).join('');
  if (activeExpTab === 'exp1') dom.expBody.innerHTML = scenarioCard('baseline');
  else if (activeExpTab === 'exp2') dom.expBody.innerHTML = scenarioCard('failure');
  else if (activeExpTab === 'exp3') dom.expBody.innerHTML = ['small6', 'highload', 'medium10', 'large12'].map(scenarioCard).join('');
  else dom.expBody.innerHTML = historyTable();
}

function openExperiments() {
  dom.modal.classList.remove('hidden');
  renderExperiments();
}

function closeExperiments() {
  dom.modal.classList.add('hidden');
}

function runBatchCurrent() {
  if (expBusy) return;
  const cfg = readConfig();
  const key = scenarioKeyFor(cfg.population, cfg.load, cfg.fault);
  const target = key !== 'custom' ? key : 'custom';
  runTrials(target, 5);
  toast(key !== 'custom' ? `Running 5 trials of ${scenarioLabel(key)}…` : `Running 5 trials of the custom configuration…`);
  openExperiments();
  activeExpTab = key !== 'custom' ? (key === 'baseline' ? 'exp1' : key === 'failure' ? 'exp2' : 'exp3') : 'history';
  renderExperiments();
}

// ---------------------------------------------------------------- wiring
dom.start.onclick = toggleStart;
dom.step.onclick = doStep;
dom.reset.onclick = resetSim;
dom.speed.onclick = toggleSpeed;
dom.preset.onchange = () => resetSim();
dom.load.onchange = () => resetSim();
dom.fault.onchange = () => resetSim();
dom.seed.onchange = () => resetSim();
dom.emergency.onclick = reportEmergency;
dom.blockroad.onclick = doBlockRoad;
dom.fail.onclick = doFail;
dom.recover.onclick = doRecover;
dom.labels.onclick = toggleLabels;
dom.follow.onclick = cycleFollow;
dom.viewReset.onclick = () => { scene.resetView(); followIdx = -1; dom.follow.textContent = 'Follow truck'; toast('Camera reset.'); };
dom.panel.onclick = () => {
  document.body.classList.toggle('focus');
  dom.panel.classList.toggle('selected', document.body.classList.contains('focus'));
};

dom.cityDistrict.onchange = () => renderCityPanel();
dom.cityActivity.onchange = () => renderCityPanel();

dom.feedFilter.addEventListener('change', () => setTimeout(() => renderFeed(true), 0));
dom.exportBtn.onclick = doExport;
dom.batch.onclick = runBatchCurrent;
dom.experiments.onclick = openExperiments;
dom.expClose.onclick = closeExperiments;
dom.modal.addEventListener('click', (e) => { if (e.target === dom.modal) closeExperiments(); });

dom.tabMessages.onclick = () => switchFeedTab('messages');
dom.tabEvents.onclick = () => switchFeedTab('events');
dom.feedFilter.onchange = () => renderFeed(true);
function switchFeedTab(tab) {
  feedTab = tab;
  dom.tabMessages.classList.toggle('active', tab === 'messages');
  dom.tabEvents.classList.toggle('active', tab === 'events');
  renderFeed(true);
}

dom.inspClose.onclick = clearSelection;

function locateAt(pos, zoom = 34) {
  const t = toWorld(pos.x, pos.z);
  scene.target.set(t.x, 1.2, t.z);
  scene.zoomD = zoom;
  scene.followId = null;
}

dom.inspBody.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn || !sim) return;
  const id = btn.dataset.id;
  const act = btn.dataset.act;
  if (act === 'select-vehicle') return selectVehicle(id);
  if (act === 'select-citizen') return selectCitizen(id);
  if (act === 'locate-citizen') { const c = sim.city?.citizenById.get(id); if (c) locateAt(c.pos); return; }
  if (act === 'locate-vehicle') { const v = sim.city?.vehicleById.get(id); if (v) locateAt(v.pos); return; }
  if (act === 'locate-building') { const b = sim.city?.buildingById.get(id); if (b) locateAt(b, 38); return; }
  if (act === 'report-building') { reportEmergency(); return; }
  const a = sim.agentById(id);
  if (!a) return;
  if (btn.dataset.act === 'disable') {
    sim.injectFailure(id);
    collectNewEvents(performance.now());
    toast(`${id} disabled. Heartbeat timeout triggers reassignment.`);
    updateAll();
  } else if (btn.dataset.act === 'repair') {
    sim.repairAgent(a);
    collectNewEvents(performance.now());
    toast(`${id} repaired and returning to service.`);
    updateAll();
  } else if (btn.dataset.act === 'follow-agent') {
    scene.setFollow(id);
    followIdx = -1;
    dom.follow.textContent = `Following ${id}`;
  }
});

function selectFromRow(row) {
  if (!row) return false;
  if (row.dataset.incident) { selectIncident(row.dataset.incident); return true; }
  if (row.dataset.agent) { selectAgent(row.dataset.agent); return true; }
  if (row.dataset.citizen) { selectCitizen(row.dataset.citizen); return true; }
  if (row.dataset.vehicle) { selectVehicle(row.dataset.vehicle); return true; }
  if (row.dataset.building) { selectBuilding(row.dataset.building); return true; }
  return false;
}

document.addEventListener('click', (e) => {
  if (e.target.closest('#experiments-modal, #inspBody, #feed, #bar, .tab, .exp-tabs, #cityActivityList')) return;
  const row = e.target.closest('[data-incident], [data-agent], [data-citizen], [data-vehicle], [data-building]');
  if (row) selectFromRow(row);
});

dom.feed.addEventListener('click', (e) => {
  selectFromRow(e.target.closest('[data-incident], [data-agent], [data-citizen], [data-vehicle]'));
});

dom.cityActivityList.addEventListener('click', (e) => {
  selectFromRow(e.target.closest('[data-citizen], [data-vehicle]'));
});

dom.cityDistrict.onchange = () => renderCityPanel();
dom.cityActivity.onchange = () => renderCityPanel();

dom.districtNav.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-district]');
  if (!btn) return;
  const id = btn.dataset.district;
  if (id === 'all') { scene.resetView(); toast('Camera: whole city.'); }
  else { scene.focusDistrict(id); toast(`Camera: ${id} district.`); }
});

function switchLeftTab(tab) {
  leftTab = tab;
  dom.tabCommand.classList.toggle('active', tab === 'command');
  dom.tabCity.classList.toggle('active', tab === 'city');
  dom.commandPanel.hidden = tab !== 'command';
  dom.cityPanel.hidden = tab !== 'city';
  if (tab === 'city') renderCityPanel();
}
dom.tabCommand.onclick = () => switchLeftTab('command');
dom.tabCity.onclick = () => switchLeftTab('city');

dom.voiceBtn.onclick = () => {
  if (!voice.supported) {
    toast('Speech synthesis is not available in this browser. Subtitles remain visible.');
    dom.voiceBtn.textContent = 'Voice n/a';
    return;
  }
  const on = voice.setEnabled(!voice.enabled);
  dom.voiceBtn.textContent = on ? 'Voice on' : 'Voice off';
  dom.voiceBtn.classList.toggle('selected', on);
  toast(on ? 'Voice on: real agent and citizen messages will be spoken, with subtitles.' : 'Voice muted. Subtitles stay visible.');
};
dom.voiceVol.oninput = () => voice.setVolume(Number(dom.voiceVol.value) / 100);
voice.setVolume(Number(dom.voiceVol.value) / 100);

dom.expTabs.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (!tab) return;
  activeExpTab = tab.dataset.tab;
  renderExperiments();
});
dom.expBody.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-exp]');
  if (!btn || expBusy) return;
  const act = btn.dataset.exp;
  const key = btn.dataset.key;
  if (act === 'run1') runTrials(key, 1);
  else if (act === 'run5') runTrials(key, 5);
  else if (act === 'open') openInCity(key);
  else if (act === 'clear') {
    expRecords = [];
    saveJson(EXP_KEY, expRecords);
    expStatus = {};
    renderExperiments();
    updateAll();
    toast('Stored experiment trials cleared. Finished-run history is kept.');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!dom.modal.classList.contains('hidden')) closeExperiments();
    else if (selection) clearSelection();
  }
  if (e.key === ' ' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement?.tagName || '')) {
    e.preventDefault();
    toggleStart();
  }
});

// ---------------------------------------------------------------- main loop
function frame(now) {
  requestAnimationFrame(frame);
  const dt = lastFrame ? Math.min(0.25, (now - lastFrame) / 1000) : 0;
  lastFrame = now;
  if (sim) {
    if (running && !sim.finished) {
      acc += dt * speed;
      let steps = 0;
      while (acc >= STEP && !sim.finished && steps++ < 40) {
        sim.step(STEP);
        acc -= STEP;
      }
      if (steps >= 40) acc = 0;
      collectNewEvents(now);
      finishRunIfNeeded();
    } else if (!running && !sim.finished && lastMsgId > 0) {
      // keep message visuals alive while paused
    }
    scene.sync(sim, { now, running: running && !sim.finished, speed });
    if (now > subtitleUntil && !dom.subtitle.hidden) dom.subtitle.hidden = true;
    if (now - lastUi > 180) {
      lastUi = now;
      renderOverview();
      renderIncidents();
      renderAgents();
      if (leftTab === 'city' && now - lastCityUi > 340) { lastCityUi = now; renderCityPanel(); }
      if (now - lastInsp > 450) { lastInsp = now; renderInspector(); }
      if (histVersion !== renderedHistVersion) { renderedHistVersion = histVersion; renderHistoryTable(); }
      const key = `${feedTab}|${dom.feedFilter.value}|${feedVersion}`;
      if (key !== lastRenderedMessageKey) renderFeed();
    }
  }
}
let renderedHistVersion = 0;

// initial state
dom.speed.textContent = `${speed}×`;
createSim();
requestAnimationFrame(frame);
