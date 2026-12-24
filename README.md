# AIDE3313 — Assignment 4: Urban Fire Emergency Multi-Agent Simulation

Interactive 3D disaster-response simulation built with **Three.js**. Autonomous agents observe the map, negotiate tasks with a **Contract Net**, exchange **publish–subscribe** messages, adapt to blocked roads, resource shortages and agent failures, and report live metrics with historical comparison.

The 3D world is a cozy low-poly rescue town diorama: grass lawn and trees around a pastel plaza, little houses with pitched roofs and rooftop hazard markers, and articulated characters (legs, arms, head, cap, face, role gear and name badge) that walk, work, and face the building they are responding to.

> **Blender:** no `.blend` file is included, because Blender cannot run in this cloud workspace. The whole diorama is generated procedurally in Three.js (`src/scene.js`). If you need a Blender version, the static scene can be exported to `.glb`, which opens and edits in Blender.

> **Group variation (unique configuration)**
> - **Scenario:** Urban Fire Emergency (fires, structural collapses with trapped people, medical casualties)
> - **Agents (8 base):** 1 Coordinator, 3 Firefighters, 2 Rescue, 1 Medical, 1 Logistics (12-agent preset: 1 Coordinator, 5 Firefighters, 3 Rescue, 2 Medical, 1 Logistics)
> - **Communication:** Publish–Subscribe event bus with structured messages `{id, t, from, to, type, content}`
> - **Coordination:** Centralized Contract Net (CFP → proposal → award) with utility-based bidding and priority-based conflict resolution
> - **Dynamic challenges:** Simultaneous emergency bursts, blocked roads (rerouting), hydrant contention, consumer-resource shortages, escalating incidents, stochastic action failures, active-agent crash and recovery
> - **Environment change:** new emergencies, severity escalation, road blocks during the run

## Quick start

```bash
npm install
npm run dev            # open http://localhost:3000
```

Other commands:

```bash
npm run build          # production build
npm run experiments    # headless batch: 4 configs x 5 seeds -> results/
```

Requirements: Node.js 18+ (tested on Node 24), a WebGL-capable browser.

## Using the simulation

1. Choose configuration in the top bar: **Agents** (8 / 12), **Load** (normal / 2× emergencies), **Fault @25s** (disables an active firefighter), **Seed**, **Speed**.
2. Press **Start** (then **Pause** / **Resume** / **Reset**).
3. The 3D map is full-screen. Drag to orbit, scroll to zoom, **click an agent** (or a row in the Agents tab) to open its inspector: private state, resources, last decision, and **Disable / Repair** buttons. The selected agent's planned route is drawn on the map. Agents walk with animated legs and arms, stop and face the building while working (or face the target while refilling/restocking), and tilt over when failed.
4. **Focus** in the top bar hides the side panels for a clean full 3D view. Clicking an agent, or pressing Focus again, brings the panels back.
5. Floating panels show:
   - **left:** live metrics (completion rate, average response time, control messages, agent utilization, failures/reassignments, conflicts, reroutes, escalations, resupplies), a run-phase bar, and a live progress chart built from recorded run events;
   - **right – Agents:** each agent's state, task, resource bar, utilization and last decision;
   - **right – Compare:** **Current run vs historical average** (runs are saved in `localStorage` when finished and stay after Reset);
   - **right – Event log:** timestamped trace with a kind filter.
6. **Run 5 trials** in the bottom dock runs 5 seeded headless repetitions of the selected configuration, saves them to history, and updates the historical averages.

## Deliverables in this repository

| Deliverable | Location |
|---|---|
| Runnable source code | `src/` (`sim/engine.js`, `sim/config.js`, `sim/experiments.js`, `scene.js`, `main.js`), `index.html` |
| Setup instructions | this README |
| Architecture diagram and workflow | [docs/architecture.md](docs/architecture.md) |
| Technical report (design, experiments, findings, limitations) | [docs/REPORT.md](docs/REPORT.md) |
| Screenshots | [docs/screenshots/](docs/screenshots/) |
| Experiment results (mean ± SD, trials, ranges) | [results/summary.csv](results/summary.csv), [results/trials.csv](results/trials.csv), [results/experiment-results.json](results/experiment-results.json) |
| Sample execution traces and logs | [results/logs/](results/logs/) (`*.log` readable, `*.json` full with incidents and metrics) |

## Screenshots

| File | Evidence |
|---|---|
| [01-initial.png](docs/screenshots/01-initial.png) | Cozy low-poly rescue town diorama in the ready state, with 8 chibi agents and name badges |
| [02-normal-operation.png](docs/screenshots/02-normal-operation.png) | Run paused with an agent inspector open (FF-2) and live telemetry |
| [03-normal-midrun.png](docs/screenshots/03-normal-midrun.png) | Normal run in progress: blocked roads (red), rooftop hazards, live chart and metrics |
| [04-normal-finished-dashboard.png](docs/screenshots/04-normal-finished-dashboard.png) | Completed run (19/19 emergencies, 100 %) |
| [05-history-comparison.png](docs/screenshots/05-history-comparison.png) | Compare tab: current run vs historical average after 5 trials |
| [06-failure-recovery-log.png](docs/screenshots/06-failure-recovery-log.png) | Event log: failure detected (heartbeat timeout), pending task reassigned, new CFP and bids |
| [07-failure-finished.png](docs/screenshots/07-failure-finished.png) | Failure run complete: 100 %, failures/reassigned 1/1, recovered FF-3 finished F-9 |
| [08-scaled-12-agents-high-load.png](docs/screenshots/08-scaled-12-agents-high-load.png) | 12-agent, high-load configuration with concurrent fires and agent states |
| [09-focus-mode.png](docs/screenshots/09-focus-mode.png) | Focus mode: panels hidden, full 3D diorama with fires, hazards and blocked roads |

## How the checklist maps to the code

| Requirement | Implementation |
|---|---|
| A. Three.js environment, Start/Pause/Resume/Reset, new emergencies | `src/scene.js` (map, roads, hazards, facilities, animated agents, click selection); `src/main.js` controls; `engine.updateEnvironment()` spawns incidents, bursts, road blocks |
| B. 8–12 agents, ≥3 roles, goals/capabilities/states, autonomous selection | `config.js` (`ROLE_SPECS`, `INCIDENT_SPECS`, `agentDefs`); `engine.evaluateUtility()`, `handleCfps()`, `idleBehavior()`, `workingBehavior()` |
| C. Publish–subscribe + Contract Net + conflicts + private/shared state | `engine.publish()`/`inboxes`; auctions in `updateCoordinator()`/`announce()`; conflict handling in `handleCfps()` and hydrant lock (`refillWaitBehavior`); private agent fields + shared `incidents`, `auctions`, `resupplyQueue`, `hydrantLocks` |
| D. Failure detection & reassignment, safeguards, adaptation | heartbeat timeout in `updateCoordinator()`; `disableAgent()`/`failAgent()`/`repairAgent()`; award validation in `onAward()`/coordinator `invalid_award`; retry limit in `workingBehavior()`; resource caps in `AGENT_LIMITS`; rerouting in `enRouteBehavior()`; resupply timeout fallback in `waitResupplyBehavior()` |
| E. Live dashboard, timestamped logs, auto metrics, experiments, history | `main.js` (`renderMetrics`, `drawChart`, `renderHistory`, `updateLog`), `engine.computeMetrics()` from recorded events, `experiments.js`, `scripts/run-experiments.mjs` |

## Notes

- The simulation engine (`src/sim/`) is pure JavaScript with no DOM or Three.js dependency, so the same logic runs in the browser and headless in Node.
- Randomness is seeded (`src/sim/rng.js`). Environment events and agent action outcomes use separate seeded streams so configurations can be compared on the same emergency sequence.
- Simulated time step is 0.1 s; the speed control only changes how many steps run per real second (up to 8×).
