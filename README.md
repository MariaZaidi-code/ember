# EMBER — Urban Fire Emergency Multi-Agent Simulation (AIDE3313 Assignment 4)

An interactive 3D disaster-response simulation built with **Three.js**. Autonomous agents observe the city, negotiate emergencies through a **Contract Net** (call for proposals → bids → award), exchange **publish–subscribe** messages with realistic transmission delays, work together on large incidents, adapt to blocked roads, limited water and supply shortages, detect and recover from agent failures, and report live metrics with historical comparisons and experiments.

The interface is **EMBER**: a dark command map of a dense 3D city with glass side panels and a bottom control bar. EMBER is now the single frontend and is wired directly to the real simulation engine in `src/sim/` — the same engine used by the headless experiment runner. Every number, list row, marker, message and log line in EMBER comes from live simulation state. EMBER does not use a CDN; Three.js is bundled by Vite.

> **Living-city simulation layer (optional, not attached to the EMBER interface).** `src/sim/livingCity.js` adds a pure-JavaScript miniature city layer: 5 districts, 60 buildings, 4 parks, 6 evacuation points, 9 signalised intersections, 120 citizens with names, appearances, 6 personalities, homes, workplaces, daily schedules, relationships, emotions, memory and emergency plans, 24 civilian cars, structured city messages with delivery and acknowledgement, hazard reactions, evacuation, sheltering, and rescue of trapped citizens. The engine attaches it only when `Simulation` is started with `{ city: true }`. The EMBER interface and the headless experiments do not attach it, so the EMBER interface and all recorded results stay exactly as before. The layer has its own tests in `tests/city.test.mjs`. Details are in [docs/architecture.md](docs/architecture.md) section 12.

> **Blender:** no `.blend` file is included, because Blender cannot run in this cloud workspace (no install, no GUI, no root). The city is generated procedurally in Three.js (`src/ember/scene.js`). The models use simple geometry that can be exported to `.glb` for Blender if needed.

> **Group variation (unique configuration)**
> - **Scenario:** Urban Fire Emergency — fires, structural collapses with trapped people, medical casualties and follow-up casualties found by rescue teams
> - **Agents (8-agent primary roster):** 1 Emergency Coordinator (`C-1`), 3 Firefighters (`FF-1` Firefighter Alpha, `FF-2` Firefighter Beta, `FF-3` Firefighter Gamma), 2 Rescue (`R-1` Rescue Alpha, `R-2` Rescue Beta), 2 Medical (`M-1` Medical Alpha, `M-2` Medical Beta). Other presets: 6 = 1C 2FF 1R 2M, 10 = 1C 4FF 3R 2M, 12 = 1C 5FF 4R 2M. There is **no logistics agent**; the supply truck is a non-agent vehicle dispatched by the coordinator.
> - **Communication:** publish–subscribe message broker with inboxes, priority classes (critical / high / normal), seeded transmission delays (about 0.1–0.4 s), heartbeat `status` messages on a separate fast path, and human-readable message text in every feed and log
> - **Coordination:** centralized Contract Net with utility bidding, a 1.2 s bid window, multi-unit support auctions for large incidents, cross-role support requests, priority-based conflict resolution and award guardrails
> - **Dynamic challenges:** simultaneous emergency bursts, blocked roads (live rerouting), limited hydrant reserves and water tanks, medical supplies and refills, rising priority over time, stochastic action failures with progress setbacks and retries, severity escalation, active-agent crash, heartbeat detection, task reassignment and repair
> - **Interfaces:** one EMBER interface — 3D city with fire trucks, rescue and medical agents, coordinator, supply truck, flames and incident markers, blocked-road barriers, communication arcs and speech bubbles; city overview KPIs; active emergency list with incident inspector; agent directory with agent inspector; timestamped message feed and filterable event log; current-versus-history table; field controls; experiments modal with recorded batch, repeated trials and stored trial history; JSON/CSV export

## Quick start

```bash
npm install
npm run dev            # open http://localhost:3000
npm test               # automated engine, logic and UI-wiring tests
npm run build          # production build
npm run experiments    # headless batch: 5 configurations x 5 seeds -> results/
```

Requirements: Node.js 18+ (tested on Node 24), a WebGL-capable browser. No backend, database or API key is needed.

## Using EMBER

**City (centre):** drag to orbit, scroll to zoom. Click an agent or an emergency marker to inspect it. Click a building to report a new emergency there. Labels toggle with **Labels**.

**Top of the left panel:** status pill (READY / RUNNING / PAUSED / COMPLETE / TIMEOUT), simulated time and the current configuration.

**Left panel**
- **City overview:** active agents, open emergencies, completion rate and count, average response time, control and total messages, agent utilization, failures / recovered, tasks reassigned — all from `sim.computeMetrics()`.
- **Active emergencies:** live list sorted by priority with type, site, severity, priority, status, assigned units and work progress; completed incidents appear below. Click a row for the incident inspector.
- **Agents:** every agent with role, current phase, task or state, water / supplies / rescue gear, utilization bar and ONLINE / OFFLINE state. Click a row for the agent inspector.
- **Current vs history (mean ± sd):** current run next to historical averages of the same configuration from finished runs and experiment trials stored in `localStorage`. History survives **Reset**.

**Right panel**
- **Inspector:** for an agent — phase, availability, assignment, position and nearest place, utilization, water or supplies bar, goal and capability, current reasoning, recent decisions with timestamps, recent communication, and **Disable agent** / **Repair agent** / **Follow**. For an incident — severity, priority, status, response and completion time, units needed, task progress, required resources, assigned agents, decision rationale and full task history.
- **Messages:** live timestamped feed with sender → receiver, message type, priority badge, readable text, incident tag and transmission delay. Filters: all, messages, tasks, decisions, recovery, environment, support. Click a row to inspect the related agent or incident.
- **Event log:** every simulation log line with time, actor, kind and filter (all, tasks, decisions, messages, conflicts, guardrails, failures, recovery, environment, support, emergencies). Conflict resolution appears here as `Declined F-x: committed to F-y (utility conflict resolved)`.

**Bottom bar (every control is functional)**
- **Start / Pause / Resume**, **Step +1s** (advance while paused), **Reset**, **Speed** (1× → 2× → 4× → 8×)
- **Agents** preset (6 / 8 / 10 / 12), **Load** (Normal / High 2× / Extreme 3×), **Fault @25s** (disables an active firefighter at t = 25 s), **Seed**
- **+ Emergency** (report a new emergency now; also works while paused), **Block road** (random road with live rerouting), **Fail agent** (make an active field agent stop responding; the coordinator detects it after the 3 s heartbeat timeout and reassigns its task), **Recover** (repair all unavailable agents)
- **Experiments…** and **Run 5 trials** (see below), **Export** (downloads `ember-trace.json` and `ember-history.csv`), **Labels**, **Follow truck**, **Reset view**, **Panels** (hide or show side panels for a full-city focus view)

**Keyboard:** `Space` starts or pauses the run; `Esc` closes the experiments modal or clears the inspector selection.

### Experiments modal

- **Experiment 1 · Normal operation:** 8 agents, normal workload, seeds 101, 202, 303, 404, 505.
- **Experiment 2 · Failure & recovery:** 8 agents, one active firefighter disabled at t = 25 s.
- **Experiment 3 · Scalability:** 6, 8, 10 and 12 agents under High 2× workload.
- Each scenario card shows the recorded batch from `results/experiment-results.json` next to trials run in EMBER (mean ± sd, count), metric rows for completion, response time, completion time, control messages, utilization, communication delay, failures, recoveries, reassignments, blocked invalid awards and escalations, plus an expandable per-trial table.
- **Run 1 trial**, **Repeat 5 trials**, **Open in city** (sets the preset, load, fault toggle and seed, then resets the city). Experiment trials are stored in `localStorage` under `emberExperimentsV2` and kept across **Reset** and page reloads. The **Stored trial history** tab lists them and can clear them.

### Experiment configurations (`src/sim/config.js`)

| Key | Experiment | Agents | Load | Fault | Seeds |
|---|---|---|---|---|---|
| `baseline` | 1 Normal operation | 8 | Normal (mean spawn interval 5.5 s) | none | 101, 202, 303, 404, 505 |
| `failure` | 2 Failure and recovery | 8 | Normal | active firefighter disabled at t = 25 s | 101, 202, 303, 404, 505 |
| `small6` | 3 Scalability | 6 | High 2× (mean interval 3.0 s) | none | 101, 202, 303, 404, 505 |
| `highload` | 3 Scalability | 8 | High 2× | none | 101, 202, 303, 404, 505 |
| `medium10` | 3 Scalability | 10 | High 2× | none | 101, 202, 303, 404, 505 |

EMBER also supports `large12` (12 agents, High 2×) in the experiments modal and in the city controls; it is computed from the same engine and stored with the other trial records.

### Results snapshot (5 seeded trials per configuration)

Raw data: `results/summary.csv`, `results/trials.csv`, `results/experiment-results.json`, sample traces in `results/logs/`.

| Metric (mean ± SD over 5 runs) | Baseline 8, normal | Failure 8, normal, fault | Small 6, 2× | High load 8, 2× | Scaled 10, 2× |
|---|---|---|---|---|---|
| Emergencies created | 20.8 ± 3.87 | 20.8 ± 3.87 | 25.2 ± 1.72 | 26.0 ± 2.19 | 28.4 ± 2.73 |
| Completion rate (%) | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 |
| Average response time (s) | 2.50 ± 0.81 | 2.77 ± 0.47 | 6.74 ± 1.00 | 4.25 ± 1.13 | 3.75 ± 1.74 |
| Average completion time (s) | 12.84 ± 1.54 | 14.06 ± 1.14 | 23.08 ± 2.42 | 17.29 ± 2.32 | 15.13 ± 3.57 |
| Control messages | 182.8 ± 35.29 | 190.2 ± 34.59 | 254.2 ± 35.34 | 254.4 ± 29.79 | 290.4 ± 30.88 |
| Agent utilization (%) | 45.14 ± 7.05 | 46.72 ± 5.49 | 58.92 ± 6.97 | 55.84 ± 4.42 | 45.30 ± 8.06 |
| Average comm delay (s) | 0.23 ± 0.01 | 0.23 ± 0.01 | 0.24 ± 0.01 | 0.23 ± 0.01 | 0.24 ± 0.00 |
| Failures detected / recovered | 0 / 0 | 1.0 / 1.0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Tasks reassigned | 0.2 ± 0.40 | 1.0 ± 0.00 | 0 | 0.2 ± 0.40 | 0.2 ± 0.40 |
| Invalid awards blocked | 1.8 ± 1.17 | 2.6 ± 1.85 | 9.0 ± 2.00 | 7.0 ± 2.19 | 5.0 ± 1.67 |
| Response effectiveness (% ≤ 10 s) | 97.38 ± 3.39 | 95.48 ± 2.55 | 76.92 ± 5.28 | 84.30 ± 9.68 | 86.30 ± 9.25 |
| Escalations (age > 45 s) | 0 | 0 | 2.4 ± 0.80 | 0.8 ± 0.75 | 0.6 ± 1.20 |

Running **Repeat 5 trials** for Experiment 1 or 2 in EMBER gives the same means (for example baseline response 2.50 ± 0.81 s, failure 2.77 ± 0.47 s), because the browser and Node use the same seeded engine.

## Deliverables in this repository

| Deliverable | Location |
|---|---|
| Runnable source code | `index.html`, `src/ember/{main,scene,logic}.js`, `src/ember/ember.css`, `src/sim/{engine,config,experiments,rng,livingCity}.js` |
| Automated tests | `tests/*.test.mjs` (`npm test`) |
| Setup and run instructions | this README |
| Architecture diagram and workflow | [docs/architecture.md](docs/architecture.md) |
| Technical report | [docs/REPORT.md](docs/REPORT.md) |
| Screenshots | [docs/screenshots/](docs/screenshots/) |
| Experiment results | `results/summary.csv`, `results/trials.csv`, `results/experiment-results.json`, `results/logs/` |

## Screenshots (all captured from the live EMBER interface)

| File | Evidence |
|---|---|
| [ember-ui.png](docs/screenshots/ember-ui.png) | EMBER running the 8-agent normal scenario: city overview KPIs, active emergencies, agent list, agent inspector for FF-1, live message feed and 3D city with fire markers |
| [ember-communication.png](docs/screenshots/ember-communication.png) | Multi-agent communication: proposal, award, CFP, refusal and incident messages with sender, receiver, type, priority, delay and readable text; agent inspector with recent decisions |
| [ember-conflict-resolution.png](docs/screenshots/ember-conflict-resolution.png) | 12-agent high-load run with the event log filtered to Conflicts: `Firefighter Alpha declined F-3: committed to F-5 (utility conflict resolved)` |
| [ember-failure.png](docs/screenshots/ember-failure.png) | Failure injection and detection: FF-1 OFFLINE in the agent list, inspector shows FAILED / Repair agent, overview shows failures 1 and tasks reassigned 1, event log shows `Agent failure detected: Firefighter Alpha (heartbeat timeout)` |
| [ember-recovery.png](docs/screenshots/ember-recovery.png) | Recovery after using the inspector Repair button: FF-1 Recovering, failures 1 / recovered 1, event log shows `Reassigning unfinished task F-2 from failed Firefighter Alpha` and `Firefighter Alpha repaired and back in service` |
| [ember-experiments.png](docs/screenshots/ember-experiments.png) | Experiments modal, Experiment 1: 5 EMBER trials stored and compared with the recorded batch (means and standard deviations match) |

## Project structure

```
index.html                  EMBER markup (side panels, inspector, feed tabs, bottom bar, experiments modal)
src/ember/
  ember.css                 EMBER theme and layout styles (including modal, tabs, inspectors, responsive rules)
  main.js                   EMBER controller: simulation loop, controls, panels, inspectors, feed, history, experiments, export
  scene.js                  EMBER 3D city view: buildings, roads, facilities, agents, fire truck, supply truck, incidents, barriers, comm FX
  logic.js                  Pure helpers: scenarios, history records, averages, formatting (tested headless)
src/sim/
  config.js                 road graph, sites, facilities, roles, incident specs, limits, loads, presets, experiment configs
  engine.js                 simulation engine: environment, broker with delays, agents, Contract Net, supply truck, failures, metrics; optional living-city layer with `city: true`
  livingCity.js             optional living-city layer: CityLife, deterministic layout, citizens, personalities, schedules, conversations, hazard response, civilian traffic, city messages (pure JS, no DOM)
  experiments.js            runTrial / runExperiment / summarize shared by Node and the browser
  rng.js                    seeded random generator (mulberry32)
tests/
  engine.test.mjs           presets, Contract Net messages, failure/recovery, controls, experiments, determinism
  logic.test.mjs            scenarios, history averaging/upsert, metric records, formatting
  city.test.mjs             optional living-city layer: layout, citizens, schedules, traffic, city messages, personality effects, rescue, unchanged emergency metrics
  ui-wiring.test.mjs        single-entry UI, element-id wiring, removed old UI files, required controls
scripts/
  run-experiments.mjs       headless batch runner -> results/
results/                    summary.csv, trials.csv, experiment-results.json, logs/*
docs/
  architecture.md           diagrams, message table, workflows, guardrails, metrics
  REPORT.md                 technical report
  screenshots/              evidence screenshots
```

The old command-centre UI files (`src/main.js`, `src/scene.js`, `src/style.css`) and its screenshots were removed. EMBER is the only interface.

## How the requirements map to the code

| Requirement | Implementation |
|---|---|
| Three.js city, Start / Pause / Resume / Step / Reset, camera controls, labels, new emergencies | `src/ember/scene.js` (procedural city, vehicles, agents, incident markers, barriers, comm arcs, speech bubbles, picking); `src/ember/main.js` controls |
| 6–12 agents, at least 3 roles, exact 8-agent roster, goals, capabilities, phases, autonomous selection | `src/sim/config.js` (`ROLE_SPECS`, `agentDefs`, `PHASE_LABEL`), `src/sim/engine.js` (`evaluateUtility`, `handleCfps`, `idleBehavior`, `workingBehavior`), EMBER agent list and inspector |
| Publish–subscribe broker, transmission delays, priorities, human-readable messages, shared vs private state | `engine.publish()` / `deliver()` / `deliverDue()` / `describeMessage()` / `commDelay()`; `sim.messages` includes `status: 'sending' \| 'delivered'`, `delay` and `deliverAt`; EMBER message feed shows them live |
| Contract Net with bids, conflicts, validation, reassignment, multi-agent collaboration | `announce()`, auction resolution window, `onAward()` guardrail, support auctions, `support.request` cross-role follow-ups, hydrant slot lock; conflict and guardrail events in the EMBER event log |
| Limited water and supplies, supply truck, refills, restocks, blocked roads and rerouting | hydrant reserves, tank 100, supplies 8, restock 6, `supplyTruck`, `routeEntity()` / `blockRandomRoad()` with Dijkstra replanning; EMBER shows water/supplies bars, supply truck and road barriers |
| Failure detection and recovery, guardrails, adaptation | heartbeat timeout 3 s, `disableAgent()` / `failAgent()` / `repairAgent()` / `injectFailure()` / `triggerFailure()`, task return to Contract Net, retry limit with progress setback, invalid award rejection; EMBER Fail agent / Recover and inspector Disable / Repair |
| Live monitoring, event log, timeline, history, exports | `main.js` renders overview KPIs, active emergencies, agents, inspectors, configuration feed, filterable event log, history table, trace and history export |
| Experiments: 3 experiments, repeated trials, recorded seeds, historical averages, charts/tables, export | `src/ember/logic.js` (`SCENARIOS`), `src/sim/experiments.js`, `scripts/run-experiments.mjs`, Experiments modal with recorded batch comparison, 1/5 trial runs, stored history, Open in city, CSV/JSON export |

## Notes

- The simulation engine (`src/sim/`) is pure JavaScript with no DOM or Three.js dependency, so the same logic runs in the browser and headless in Node.
- Randomness is seeded (`src/sim/rng.js`). Environment events, action outcomes and communication delays use separate seeded streams so configurations can be compared on the same emergency sequence.
- The simulation step is 0.1 s; the speed control only changes how many steps run per real second (the browser clamps a slow frame to 0.25 s so a lagging tab does not jump ahead).
- All agent messages are shown as plain sentences. Structured payloads remain internal and are kept in exports and `results/logs/*.json`.
- Ambient pedestrians in the 3D city are decorative and do not affect the simulation; all agents, fires, resources, decisions and metrics come from the engine.
- The living-city layer is not attached by EMBER and not used by `npm run experiments`. It is tested headlessly in `tests/city.test.mjs`, and its city messages are stored in `sim.city.messages` and logged as `city` / `alert` events, never through the emergency broker. So `controlMessages` and `messagesTotal` do not change when the layer is on.
- EMBER's history is stored per browser in `localStorage`: `emberHistoryV2` for finished runs and `emberExperimentsV2` for experiment trials. Clearing site data removes it.
