# AIDE3313 — Assignment 4: Complete 3D Multi-Agent Urban Fire Emergency Response Simulation

An interactive 3D disaster-response simulation built with **Three.js**. Autonomous agents observe the city, negotiate emergencies through a **Contract Net** (call for proposals → bids → award), exchange **publish–subscribe** messages with realistic transmission delays, work together on large incidents, adapt to blocked roads, limited water and supply shortages, detect and recover from agent failures, and report live metrics with historical comparisons and three controlled experiments.

The 3D world is a cozy low-poly rescue town diorama: a grass island with trees, a 3×3 road grid, eight site buildings with rooftop hazard markers, a fire station, an emergency HQ, a supply depot, a medical store and two hydrants. Articulated characters (legs, arms, head, cap, face, role gear, name badge) walk, ride in vehicles, work on the building they respond to, and show their current phase. Fires, collapses and casualties have visible markers, blocked roads turn red, and communication links and short human-readable speech bubbles appear over the map while messages are in transit.

> **Blender:** no `.blend` file is included, because Blender cannot run in this cloud workspace (no install, no GUI, no root). The whole diorama is generated procedurally in Three.js (`src/scene.js`). The same model and animation logic is built from simple geometry that can be exported to `.glb` for Blender if needed.

> **Group variation (unique configuration)**
> - **Scenario:** Urban Fire Emergency — fires, structural collapses with trapped people, medical casualties and follow-up casualties found by rescue teams
> - **Agents (8-agent primary roster, exact):** 1 Emergency Coordinator (`C-1`), 3 Firefighters (`FF-1` Firefighter Alpha, `FF-2` Firefighter Beta, `FF-3` Firefighter Gamma), 2 Rescue (`R-1` Rescue Alpha, `R-2` Rescue Beta), 2 Medical (`M-1` Medical Alpha, `M-2` Medical Beta). Other presets: 6 = 1C 2FF 1R 2M, 10 = 1C 4FF 3R 2M, 12 = 1C 5FF 4R 2M. There is **no logistics agent**; the supply truck is a non-agent vehicle dispatched by the coordinator.
> - **Communication:** publish–subscribe message broker with inboxes, priority classes (critical / high / normal), seeded transmission delays (about 0.2–0.3 s), heartbeat `status` messages on a separate fast path, and human-readable message text in every feed and log
> - **Coordination:** centralized Contract Net with utility bidding, a 1.2 s bid window, multi-unit support auctions for large incidents, cross-role support requests, priority-based conflict resolution and award guardrails
> - **Dynamic challenges:** simultaneous emergency bursts, blocked roads (live rerouting), limited hydrant reserves and water tanks, medical supplies and refills, rising priority over time, stochastic action failures with progress setbacks and retries, severity escalation, active-agent crash, heartbeat detection, task reassignment and repair
> - **Environment change:** new emergencies, severity escalation, road blocks during the run
> - **Interfaces:** 3D diorama with vehicles, communication arcs and speech bubbles; command-center HUD with overview KPIs, active emergencies, agent directory, agent and incident inspectors, believable event log, live communications feed, timeline, task progress, camera views (overview / street / top), focus mode and an Experiments & Analytics modal

## Quick start

```bash
npm install
npm run dev            # open http://localhost:3000
```

Other commands:

```bash
npm run build          # production build
npm run experiments    # headless batch: 5 configurations x 5 seeds -> results/
```

Requirements: Node.js 18+ (tested on Node 24), a WebGL-capable browser. No backend, database or API key is needed.

## Using the simulation

1. **Start:** press **Start** in the top bar (then **Pause** / **Resume** / **Reset**). The status pill shows Ready, Running, Paused or Complete.
2. **Top bar:** status, simulated time, active agents (for example 8/8), active incidents, focus mode and the Experiments button.
3. **Bottom dock:** choose **Agents** (6 / 8 / 10 / 12), **Load** (Normal / High 2× / Extreme 3×), **Fault @25s** (disables an active firefighter at t = 25 s), **Seed**, **Speed** (up to 8×) and **Run 5 trials**. Some combinations map to a named experiment configuration shown in the Experiments modal.
4. **Left panel:**
   - **City overview:** emergencies created, completion rate, average response time, control messages, agent utilization, failures / recovered, failed tasks, recoveries, and a compact chart of created / completed / open emergencies; all read from the running simulation.
   - **Active emergencies:** live list with type, building, severity, priority and status. Click a row (or a marker on the map) to open the incident inspector.
   - **Agent directory:** every agent with its current phase, task and utilization. Click a row (or the agent on the map) to open the agent inspector.
   - **Field controls:** **+ Emergency** (spawn an extra incident), **Block road** (block a random road) and **Fail agent** (disable a random active field agent). They work while the simulation is paused too.
   - **Camera views:** Overview, Street, Top and Focus. In focus mode the side panels hide and the diorama fills the screen; click **Focus** again to return.
5. **Right panel:**
   - **Agent inspector:** display phase, availability, current assignment, water / supplies bar, location, utilization, goals, capability, current reasoning, recent decisions and recent communications. **Disable agent** and **Repair agent** buttons act on the selected agent.
   - **Incident inspector:** severity, priority, building and type, response status, response time, required resources and units, requirement note, assigned agents, progress bar and incident history (creation, Contract Net selection with bids, arrival, completion).
   - **Event log tab:** readable timestamped events with a filter (all, tasks, decisions, messages, failures, recovery, conflicts, adaptation, support, guardrails, emergencies) and **Export**.
   - **History tab:** current run versus historical average for the same configuration (completion, response time, completion time, control messages, utilization, average communication delay, failures, recoveries, reassigned tasks, water used) with deltas. Saved runs live in `localStorage` and survive **Reset**.
6. **Bottom-center panel:** **Communications** (live message feed with priority badges), **Timeline** (chronological readable events) and **Task progress** (per-incident status).
7. **Experiments (top bar button):** opens *Experiments & Analytics* with the three experiments, recorded repetitions, charts and tables:
   - **Experiment 1 · Normal operation** — 8 agents, normal load.
   - **Experiment 2 · Failure and recovery** — 8 agents, one active firefighter disabled at t = 25 s.
   - **Experiment 3 · Scalability under high load** — 6, 8 and 10 agents with 2× emergencies.
   - Each configuration has **Repeat 5 trials**, **Run 1 trial** and **Open in city**. **Import recorded batch** loads the 25 runs produced by `npm run experiments`. **Export results CSV** and **Export JSON** download raw data.

### Experiment configurations (`src/sim/config.js`)

| Key | Experiment | Agents | Load | Fault | Seeds |
|---|---|---|---|---|---|
| `baseline` | 1 Normal operation | 8 | Normal (mean spawn interval 5.5 s) | none | 101, 202, 303, 404, 505 |
| `failure` | 2 Failure and recovery | 8 | Normal | active firefighter disabled at t = 25 s | 101, 202, 303, 404, 505 |
| `small6` | 3 Scalability | 6 | High 2× (mean interval 3.0 s) | none | 101, 202, 303, 404, 505 |
| `highload` | 3 Scalability | 8 | High 2× | none | 101, 202, 303, 404, 505 |
| `medium10` | 3 Scalability | 10 | High 2× | none | 101, 202, 303, 404, 505 |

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

## Deliverables in this repository

| Deliverable | Location |
|---|---|
| Runnable source code | `src/` (`sim/engine.js`, `sim/config.js`, `sim/experiments.js`, `sim/rng.js`, `scene.js`, `main.js`, `style.css`), `index.html` |
| Setup and run instructions | this README |
| Architecture diagram and workflow | [docs/architecture.md](docs/architecture.md) |
| Technical report (design, experiments, results, evaluation, references) | [docs/REPORT.md](docs/REPORT.md) |
| Screenshots | [docs/screenshots/](docs/screenshots/) |
| Experiment results (mean ± SD, trials, ranges) | [results/summary.csv](results/summary.csv), [results/trials.csv](results/trials.csv), [results/experiment-results.json](results/experiment-results.json) |
| Sample execution traces and logs | [results/logs/](results/logs/) (`*.log` human-readable, `*.json` full with incidents, messages and metrics) |

## Screenshots

| File | Evidence |
|---|---|
| [01-initial.png](docs/screenshots/01-initial.png) | Ready state: diorama, 8 agents (Emergency Coordinator, 3 Firefighters, 2 Rescue, 2 Medical), idle vehicles at home bases, HUD panels |
| [02-normal-operation.png](docs/screenshots/02-normal-operation.png) | Normal run in progress with the Firefighter Beta inspector: phase EXECUTING, assignment F-1, water tank, current reasoning, recent decisions, live communications |
| [03-incident-inspector.png](docs/screenshots/03-incident-inspector.png) | Incident inspector for R-1 Collapse / Trapped: severity, required units, two assigned rescue agents, progress and incident history with Contract Net utilities |
| [04-normal-finished-dashboard.png](docs/screenshots/04-normal-finished-dashboard.png) | Completed normal run (100 %, 26/26 emergencies, failures 0), human-readable event log, completed incidents |
| [05-history-comparison.png](docs/screenshots/05-history-comparison.png) | History tab: current run versus historical average (n = 6) with delta column |
| [06-failure-agent-recovering.png](docs/screenshots/06-failure-agent-recovering.png) | Fault run at t = 33.8 s: Firefighter Beta FAILED / Unavailable, failures 1/1, 6/8 agents active, reassignment and route replanning in recent decisions |
| [07-failure-recovery-log.png](docs/screenshots/07-failure-recovery-log.png) | Recovery filter in the event log: unfinished task reassigned, agent repaired and back online |
| [08-failure-finished.png](docs/screenshots/08-failure-finished.png) | Failure run complete: 100 %, failures 1, recovered 1, failed tasks 1, repaired Firefighter Beta idle and available |
| [09-scaled-10-agents-high-load.png](docs/screenshots/09-scaled-10-agents-high-load.png) | 10-agent, high-load configuration: 10/10 agents, 8 active emergencies, CFP for new fire F-7, multiple vehicles on the map |
| [10-focus-mode.png](docs/screenshots/10-focus-mode.png) | Focus mode: panels hidden, full diorama with fires, vehicles, communication arcs and readable speech bubbles |
| [11-experiments-modal.png](docs/screenshots/11-experiments-modal.png) | Experiments & Analytics modal: recorded batch, Experiment 1 with summary cards, repetition buttons and export controls |
| [12-scalability-comparison.png](docs/screenshots/12-scalability-comparison.png) | Experiment 3: 6 / 8 / 10 agents under 2× load with real-data bar charts (response time, completion rate, messages, utilization, water, completion time) |
| [13-conflict-resolution.png](docs/screenshots/13-conflict-resolution.png) | Conflict resolution: event log filtered to Conflicts, showing a firefighter and a medical agent each declining a lower-utility incident in favour of their committed one |

## Project structure

```
index.html                  HUD layout: top bar, panels, bottom dock, experiments modal
src/
  style.css                 command-center styles and responsive rules
  main.js                   UI wiring: controls, inspectors, feeds, history, experiments modal, charts, exports
  scene.js                  Three.js diorama: map, buildings, vehicles, agents, comm arcs, speech bubbles, picking, camera views
  sim/
    config.js               road graph, sites, facilities, roles, incident specs, limits, loads, presets, experiment configs
    engine.js               simulation engine: environment, broker with delays, agents, Contract Net, supply truck, failures, metrics
    experiments.js          runTrial / runExperiment / summarize shared by Node and the browser
    rng.js                  seeded random generator (mulberry32)
scripts/
  run-experiments.mjs       headless batch runner -> results/
results/                    summary.csv, trials.csv, experiment-results.json, logs/*
docs/
  architecture.md           diagrams, message table, workflows, guardrails, metrics
  REPORT.md                 technical report
  screenshots/              evidence screenshots
```

## How the requirements map to the code

| Requirement | Implementation |
|---|---|
| Three.js environment, Start / Pause / Resume / Reset, camera views, focus mode, new emergencies | `src/scene.js` (diorama, vehicles, communication FX, speech bubbles, camera views, click picking); `src/main.js` controls; `engine.updateEnvironment()` spawns incidents, bursts, road blocks and escalation |
| 6–12 agents, at least 3 roles, exact 8-agent roster, goals, capabilities, phases, autonomous selection | `config.js` (`ROLE_SPECS`, `agentName`, `PHASE_LABEL`, `agentDefs`, `EXPERIMENT_CONFIGS`); `engine.evaluateUtility()`, `handleCfps()`, `idleBehavior()`, `workingBehavior()`, `updatePhase()` |
| Publish–subscribe broker, transmission delays, priorities, human-readable messages | `engine.publish()` / `deliver()` / `deliverDue()` / `describeMessage()` / `commDelay()`; `sim.messages`, pending queue with `deliverAt`; bottom communications feed and scene bubbles read the same records |
| Contract Net with bids, conflicts, validation, reassignment, multi-agent collaboration | `announce()`, `handleCfps()`, auction resolution window in `updateCoordinator()`, `onAward()` guardrail, support auctions (`announce(inc, true)`), `support.request` cross-role follow-ups, hydrant slot lock | 
| Limited water and supplies, supply truck, refills, restocks, road blocks and rerouting | hydrant reserves (`hydrantReserve 260`, recovery 2/s), tank 100 and refill rate 25/s, supplies 8 and restock 6, `supplyTruck` cargo 65 water / 4 supplies, `routeEntity()` / `blockRandomRoad()` with Dijkstra replanning |
| Failure detection and recovery, guardrails, adaptation | heartbeat timeout 3 s in `updateCoordinator()`, `failAgent()` / `repairAgent()`, task return to Contract Net, retry limit 2 with progress setback, invalid award rejection, resupply timeout fallback |
| Live dashboard, history, readable logs, timeline, task progress, exports | `main.js` (`renderMetrics`, `drawChart`, `renderSelection`, `updateFeed`, `renderTimeline`, `renderTasks`, `renderHistory`, `updateLog`, `renderExperiments`, `renderExpCharts`, export handlers), `engine.computeMetrics()` |
| Experiments: 3 experiments, at least 5 trials each, recorded seeds, historical averages, charts, export | `config.js` (`EXPERIMENT_CONFIGS`, `SEEDS`), `sim/experiments.js`, `scripts/run-experiments.mjs`, Experiments modal with `runExperiment` in-page and CSV/JSON export |

## Notes

- The simulation engine (`src/sim/`) is pure JavaScript with no DOM or Three.js dependency, so the same logic runs in the browser and headless in Node.
- Randomness is seeded (`src/sim/rng.js`). Environment events, action outcomes and communication delays use separate seeded streams so configurations can be compared on the same emergency sequence.
- The simulation step is 0.1 s; the speed control only changes how many steps run per real second (1× to 8×; the browser clamps a slow frame to 0.25 s so a lagging tab does not jump ahead).
- All agent messages are shown as plain sentences. Structured payloads remain internal and are kept in `results/logs/*.json` for inspection.
- The simulation engine runs inside the browser page and the same module runs headlessly in Node for batches, so the live app and the recorded results share one source of truth; no WebSocket server is needed. A WebSocket split (engine process + thin client) would be a straightforward extension and is noted in the report.
