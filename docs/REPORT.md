# AIDE3313 — Assignment 4 Technical Report

## Complete 3D Multi-Agent Urban Fire Emergency Response Simulation: a Three.js Multi-Agent System with Delayed Publish–Subscribe Messaging, Contract Net Coordination, Failure Recovery and Controlled Experiments

**Scenario:** Urban Fire Emergency (fires, structural collapses, medical casualties and follow-up casualties found by rescue teams)
**Agents:** 8 primary (1 Emergency Coordinator, 3 Firefighters, 2 Rescue, 2 Medical); presets for 6, 10 and 12 agents
**Communication:** publish–subscribe broker with priority classes, seeded transmission delays and human-readable messages
**Coordination:** centralized Contract Net with utility bidding, multi-unit support auctions and cross-role support requests
**Dynamic challenges:** simultaneous emergency bursts, blocked roads, limited hydrant reserves and water tanks, medical supplies, stochastic action failures, severity escalation, active-agent crash and repair

---

## 1. Introduction and design goals

This project delivers an interactive 3D disaster-response simulation in which autonomous agents must handle emergencies that appear, grow and change during a run. The design keeps the 3D world readable (a 3×3 road grid, eight site buildings, six facilities) so that the assessment focus stays on multi-agent behaviour: observation, decision-making, communication, negotiation, collaboration, guardrails, recovery and measurable results.

The chosen configuration is unique: **Urban Fire Emergency** with a **publish–subscribe message bus** and a **centralized Contract Net**. No agent follows a scripted path, assignment or dialogue. The environment only generates events with a seeded random process; positions, bids, awards, route choices, refills, resupplies, reassignments and completion times are all outputs of local agent decisions and message exchange. The 3D scene only visualises simulation state.

The primary roster is exactly eight agents:

| Id | Agent | Role goal | Capability | Consumable | Base |
|---|---|---|---|---|---|
| C-1 | Emergency Coordinator | Resolve all emergencies fairly and quickly; keep units alive | — | — | Emergency HQ |
| FF-1 | Firefighter Alpha | Extinguish fires and protect the city | fire | water 0–100 | Fire Station |
| FF-2 | Firefighter Beta | same | fire | water 0–100 | Fire Station |
| FF-3 | Firefighter Gamma | same | fire | water 0–100 | Fire Station |
| R-1 | Rescue Alpha | Clear collapses and free trapped people | rescue | — | Supply Depot |
| R-2 | Rescue Beta | same | rescue | — | Supply Depot |
| M-1 | Medical Alpha | Treat casualties | medical | supplies 0–8 | Medical Store |
| M-2 | Medical Beta | same | medical | supplies 0–8 | Medical Store |

There is no logistics agent. A **supply truck** is a non-agent vehicle dispatched by the coordinator when a unit requests water or supplies. Other presets scale the field roles: 6 = 1C 2FF 1R 2M, 10 = 1C 4FF 3R 2M, 12 = 1C 5FF 4R 2M. Agents display the phases **IDLE, OBSERVING, PLANNING, NEGOTIATING, ASSIGNED, MOVING, EXECUTING, WAITING, FAILED, RECOVERING, COMPLETED** in the inspector and directory (`agent.phase`), backed by an internal movement/work state machine.

## 2. System architecture and design

### 2.1 Layers

The system has three layers (full diagram in `docs/architecture.md`):

1. **Simulation engine** (`src/sim/engine.js`, pure JavaScript, no DOM or Three.js dependency): environment, road graph, incidents, agents, message broker, Contract Net, supply truck, hydrants, failure detection, metrics.
2. **UI controller** (`src/main.js`): top bar, city overview KPIs and chart, active emergencies, agent directory, agent and incident inspectors, believable event log with filters, communications feed, timeline, task progress, history comparison, field controls, camera views, experiments modal, exports.
3. **Three.js view** (`src/scene.js`): a cozy low-poly rescue town diorama built procedurally — grass island with trees, 3×3 road grid, eight pastel buildings with rooftop hazard markers, fire station, emergency HQ, supply depot, medical store, hydrants, articulated characters, role vehicles (fire truck, rescue vehicle, ambulance) and the supply truck, fires, road-block barriers, selection highlights, communication arcs and short speech bubbles.

The same `Simulation` class runs in the browser and headlessly in Node (`src/sim/experiments.js`, `scripts/run-experiments.mjs`), so the recorded experiment numbers come from exactly the code the user runs in the page. A browser run of the baseline configuration with seed 101 produced 26/26 completed, average response time 2.43 s, 225 control messages and 57.5 % utilization; the headless baseline trial with seed 101 produced the same values (2.43 s, 225 messages, 57.5 %). The failure configuration matched in the same way (seed 101: 3.42 s, 231 messages, 55.8 %).

The work was done in JavaScript with Three.js and Vite (Node 24), seeded RNG (`src/sim/rng.js`, mulberry32), browser `localStorage` for run history and Canvas 2D for charts. The engine runs inside the page and the headless runner imports the same module, so no WebSocket or database server is needed; a split into an engine process plus a thin WebSocket client would be a direct extension (see Section 6).

**Blender note.** Blender cannot run in this cloud workspace (no installation, no GUI, no root), so the diorama is generated procedurally in Three.js. The models and animation logic are built from simple geometry (houses, vehicles, characters) that can be exported as `.glb` and opened in Blender if a `.blend` file is required. No `.blend` file is claimed or included.

### 2.2 Environment

- **Road graph:** 3×3 grid, 9 nodes, 12 named edges. Blocked roads are removed from the graph; Dijkstra computes shortest paths for agents and the supply truck.
- **Sites (8):** North Market, East Tower, West Clinic, Central Plaza, Riverside Mall, South School, Southwest Houses, Southeast Offices with types fire, rescue, medical.
- **Facilities (6):** Emergency HQ, Hydrant West, Hydrant East, Supply Depot, Medical Store, Fire Station.
- **Incidents:** fire needs water (0.45 units per work unit), medical needs supplies (0.08 per work unit), rescue needs a rescue kit only. Work = base + per-severity × severity. Priority = `severity × 10 + min(20, age × 0.5)` so neglected incidents become more attractive. A fire or rescue incident with severity 3 needs **two units** (`unitsRequired`); lower severities and all medical incidents need one.
- **Follow-up collaboration:** a rescue unit that finishes an incident of severity ≥ 2 sends `support.request`; the coordinator creates a follow-up medical incident at the same site if none is active there.
- **Road blocks:** two per run (at 0.2 s and about 18 s, keeping the graph connected), plus the **Block road** button. Every en-route or restocking agent and the supply truck detect the stale route and replan to the same target.
- **Resources:** water tank 100, refill 25/s; hydrant reserve 260 with recovery 2/s and one refill slot per hydrant; medical supplies 8, restock 6 at the Medical Store; supply truck carries 65 water or 4 supplies at speed 15; resupply wait timeout 25 s with self-service fallback.
- **Escalation:** an open incident older than 45 s gains one severity level once.
- **Stochastic action failures:** a small seeded chance per working step sets progress back; after 2 failed attempts the agent abandons the task and the coordinator re-announces it.
- **Fault injection:** at t = 25 s the fault configuration disables a firefighter that is currently active (busy, so pending work exists). The **Fail agent** button does the same on demand.

### 2.3 Communication

All messages go through a publish–subscribe broker (`publish`, `deliverDue`, `deliver`) and are delivered to inboxes of the destination (agent id, `role:<role>` or `all`). A record holds `{id, t, from, to, type, content, priority, incidentId, status, text, delay, deliverAt}`.

- **Priority and delay:** critical messages (new incident, road blocked, agent failed, task failed) have base delay 0.08 s, high-priority messages (CFP, proposal, award, refuse, completion reports, support/resupply requests) 0.12 s, normal messages 0.20 s; each adds a seeded uniform 0–0.24 s. The measured average delay is 0.22–0.24 s in all configurations. Heartbeats (`status`, every 1 s) use an immediate fast path, are never logged and are excluded from the control-message count.
- **Message types:** `incident.new`, `road.blocked`, `cfp`, `proposal`, `award`, `award.accepted`, `refuse`, `task.complete`, `task.failed`, `support.request`, `resupply.request`, `resupply.delivered`, `resupply.completed`, `agent.failed`, `agent.recovered`, `status`.
- **Human-readable output:** `describeMessage()` converts every structured record to one plain sentence. The communications feed, event log, timeline, speech bubbles, exported log and `*.log` traces show only these sentences; structured `content` stays internal and is kept in `results/logs/*.json` for inspection.

Examples from `results/logs/baseline-sample.log`:

```
[   5.5s] message    C-1   → Rescue Beta: Request for a support unit on R-1: collapse / trapped at South School, priority 30.6 (1 unit already working)
[  15.3s] message    R-2   → Emergency Coordinator: Requested medical support at South School for R-1
[  15.6s] support    C-1   Rescue Beta requested medical support at South School; dispatching a medical team (M-3)
[  18.0s] adaptation FF-2  Route to F-4 replanned after road block
```

### 2.4 Autonomous decision-making

When an incident is pending, the coordinator opens a Call for Proposals to every idle, alive unit of the matching role and opens an auction (bid window 1.2 s). Each agent evaluates every CFP it received:

> `utility = 1.6 × priority − 0.22 × distance − shortfallPenalty`

`shortfallPenalty` is `max(0, waterNeeded − water) × 0.12` for fires and `max(0, suppliesNeeded − supplies) × 1.2` for medical incidents. A firefighter with less than 12 water, or a medical unit with no supplies, cannot bid. The agent bids only its best option and refuses the others with a readable reason ("agent busy", "committed to higher-utility F-3", "insufficient water"). The decision text stored in the inspector explains the bid, for example: "Bid on F-1 with utility 44.2 — critical priority 30, close, enough water".

Idle agents also act without orders: a firefighter below 35 water drives to the nearest hydrant with reserve ("Water low (16.1); going to Hydrant East to refill proactively"); a medical unit below 2 supplies restocks at the Medical Store; a working unit that runs low requests resupply from the coordinator, which dispatches the supply truck.

### 2.5 Coordination, conflicts and collaboration

1. **Task (utility) conflict:** when two incidents are announced together, the same unit receives two CFPs in the same tick. It bids the higher-utility one and refuses the other; the refused incident gets the next bidder or is re-announced.
2. **Bidder conflict:** several units bid for one incident; after 1.2 s only the highest valid utility receives the award (tie → lower id). Bids are valid only if the agent is still idle, alive, notified and not already on that incident.
3. **Resource conflict:** a second firefighter at a busy hydrant waits (`refill_wait`, phase WAITING). When the slot is released, the waiting agent takes it; the conflict and resolution are logged and counted. A dry hydrant (reserve below 0.5) sends the agent to the other hydrant.
4. **Stale / duplicate award (guardrail):** an agent may bid in successive auctions while its first proposal waits. If it wins two auctions, the second award arrives at a busy agent; the agent rejects it with `refuse invalid_award` and the coordinator logs "Invalid assignment to X rejected (agent already holds a task); resolution recorded". This guardrail fires regularly (mean 1.8 per baseline run, 7.0 under 8-agent high load, 9.0 with 6 agents). Blocking new bids while a proposal is pending was tried and reverted: it slowed response time to 5.28 s with 6 agents and completion dropped to 95.6 %. The optimistic-bid-plus-guardrail design gives faster response at the cost of rejected duplicate awards.
5. **Multi-unit collaboration:** for a fire or rescue incident with severity 3, the coordinator awards the first unit, then opens a **support auction** to fill the second seat while the incident is still understaffed. Two units work the same incident; each has its own route and water. If no second unit is free, the incident continues with one unit.
6. **Cross-role support:** finishing a serious rescue triggers a medical follow-up incident as described above; rescue teams therefore indirectly increase the medical workload (visible in the created-incident counts).

### 2.6 Failure detection, recovery and safeguards

- **Detection:** field agents publish a heartbeat every 1 s. If no heartbeat arrives for 3 s, the coordinator marks the agent failed (`failAgent`), logs "Agent failure detected: Firefighter Beta (heartbeat timeout)", broadcasts `agent.failed`, releases its hydrant slot and removes it from the incident it held.
- **Reassignment:** if the failed agent was the last unit on the incident, the incident returns to `pending` and is re-announced through the normal CFP process ("Reassigning unfinished task F-4 from failed Firefighter Beta"). If another unit still works on it, a replacement support auction opens.
- **Repair:** after 15 s the agent is repaired, enters `RECOVERING` for 2 s, then returns to `IDLE`; the log shows "Firefighter Beta repaired and back in service" and "Firefighter Beta is back online".
- **Other guardrails:** award validation (agent and incident state, route exists, capability match, not already on the incident); retry limit 2 with progress setback; resource caps (tank 100, supplies 8, truck cargo, hydrant reserve, one refill slot); resupply timeout 25 s with self-service fallback; route replanning on road-block version changes.

### 2.7 Monitoring, metrics and interfaces

The engine computes metrics from recorded events and state (`computeMetrics()`): completion rate, average response time, average completion time, response effectiveness (share of incidents first assigned within 10 s), control messages, average communication delay, utilization overall and per agent/role, failures detected, recoveries, tasks reassigned, failed tasks, action failures, conflicts resolved, invalid assignments, replans, escalations, abandoned tasks, no-bid auctions, blocked roads, resupply requests/delivered, support requests, water used and supplies used.

The UI is a command center:

- **Top bar:** status (Ready / Running / Paused / Complete), simulated time, active agents, active incidents, focus mode, Experiments.
- **Left panel:** city overview KPIs, compact created/completed/open chart, active emergencies list, agent directory with phase, task and utilization, field controls (+ Emergency, Block road, Fail agent), camera views (Overview, Street, Top) and Focus.
- **Center:** 3D diorama with vehicles, comm arcs, speech bubbles; click an agent marker or incident marker to inspect it.
- **Right panel:** agent inspector (phase, availability, assignment, water/supplies bar, location, utilization, goals, capability, current reasoning, recent decisions, recent communications, Disable/Repair) or incident inspector (severity, priority, building, status, response time, required resources/units, requirement note, assigned agents, progress, history); below it the Event log (filters, Export) and History tabs.
- **Bottom-center panel:** Communications (live feed with priority badges), Timeline (readable chronology) and Task progress (per-incident state).
- **Dock:** Agents, Load, Fault @25s, Seed, Speed, Run 5 trials.
- **Experiments modal:** three experiments with recorded repetitions, summary cards, per-trial table, bar charts, Repeat 5 trials / Run 1 trial / Open in city, Import recorded batch, Export results CSV / JSON.

All live values update from the running simulation; no number is hard-coded in the UI. Runs are saved to `localStorage` when finished and survive **Reset**. The History tab shows current versus historical average with deltas for the same configuration.

## 3. Experimental setup

All experiments use fixed seeds **101, 202, 303, 404, 505** and **5 repetitions** per configuration, run headlessly by `npm run experiments` (25 runs in total, about 0.6 s). Step 0.1 s; new emergencies appear until t = 65 s; a run ends when every emergency is completed or at t = 190 s (no run reached the limit). Environment events, action outcomes and communication delays use separate seeded streams so configurations face the same emergency schedule per seed; incident totals differ slightly across populations because follow-up medical incidents from rescue teams depend on rescue behaviour. Two roads are blocked per run at 0.2 s and 18 s, and simultaneous emergency bursts at 12 s and 38 s create genuine utility conflicts (more bursts under high load).

| Key | Experiment | Agents (C/FF/R/M) | Load | Fault | Purpose |
|---|---|---|---|---|---|
| `baseline` | 1 Normal operation | 8 (1/3/2/2) | Normal, mean interval 5.5 s | none | Reference behaviour |
| `failure` | 2 Failure and recovery | 8 (1/3/2/2) | Normal | firefighter index 1 disabled at t = 25 s | Detection, reassignment, repair |
| `small6` | 3 Scalability | 6 (1/2/1/2) | High 2×, mean interval 3.0 s | none | Under-capacity team |
| `highload` | 3 Scalability | 8 (1/3/2/2) | High 2× | none | Reference team under stress |
| `medium10` | 3 Scalability | 10 (1/4/3/2) | High 2× | none | Scaled team under stress |

Raw data: `results/summary.csv`, `results/trials.csv`, `results/experiment-results.json`; sample traces: `results/logs/{baseline,failure,highload,small6,medium10}-sample.{log,json}`. The 5-agent AIDE3313 expectation of "at least 5 trials per experiment" is met by all five configurations.

## 4. Results

Values are mean ± standard deviation over 5 seeded runs. Raw data and per-trial values are in `results/`.

| Metric (5 runs) | Baseline 8, normal | Failure 8, normal, fault | Small 6, 2× | High load 8, 2× | Scaled 10, 2× |
|---|---|---|---|---|---|
| Emergencies created | 20.8 ± 3.87 [16–26] | 20.8 ± 3.87 [16–26] | 25.2 ± 1.72 [22–27] | 26.0 ± 2.19 [23–29] | 28.4 ± 2.73 [26–33] |
| Emergencies completed | 20.8 ± 3.87 | 20.8 ± 3.87 | 25.2 ± 1.72 | 26.0 ± 2.19 | 28.4 ± 2.73 |
| Completion rate (%) | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 |
| Avg response time (s) | 2.50 ± 0.81 [1.59–3.98] | 2.77 ± 0.47 [1.97–3.42] | 6.74 ± 1.00 [5.24–8.15] | 4.25 ± 1.13 [3.35–6.37] | 3.75 ± 1.74 [1.64–6.67] |
| Avg completion time (s) | 12.84 ± 1.54 [11.15–15.29] | 14.06 ± 1.14 [12.36–15.50] | 23.08 ± 2.42 [19.31–26.16] | 17.29 ± 2.32 [14.84–20.30] | 15.13 ± 3.57 [10.09–20.87] |
| Response effectiveness (% ≤ 10 s) | 97.38 ± 3.39 | 95.48 ± 2.55 | 76.92 ± 5.28 | 84.30 ± 9.68 | 86.30 ± 9.25 |
| Control messages | 182.8 ± 35.29 [142–225] | 190.2 ± 34.59 [150–231] | 254.2 ± 35.34 [214–320] | 254.4 ± 29.79 [210–291] | 290.4 ± 30.88 [234–319] |
| Avg comm delay (s) | 0.23 ± 0.01 | 0.23 ± 0.01 | 0.24 ± 0.01 | 0.23 ± 0.01 | 0.24 ± 0.00 |
| Agent utilization (%) | 45.14 ± 7.05 [36.1–57.5] | 46.72 ± 5.49 [39.1–55.8] | 58.92 ± 6.97 [47.3–67.9] | 55.84 ± 4.42 [49.1–62.5] | 45.30 ± 8.06 [38.8–60.5] |
| Failures detected / recovered | 0 / 0 | 1.0 / 1.0 (every run) | 0 / 0 | 0 / 0 | 0 / 0 |
| Tasks reassigned | 0.2 ± 0.40 | 1.0 ± 0.00 | 0 | 0.2 ± 0.40 | 0.2 ± 0.40 |
| Failed tasks (reported by agents) | 0.4 ± 0.80 | 1.0 ± 0.00 | 0 | 0.4 ± 0.80 | 0.4 ± 0.80 |
| Action failures (setback) | 4.0 ± 2.45 | 4.0 ± 2.45 | 4.6 ± 1.85 | 4.4 ± 2.06 | 5.2 ± 1.94 |
| Utility conflicts resolved | 0.8 ± 0.98 | 1.0 ± 1.26 | 5.0 ± 3.16 | 3.0 ± 2.28 | 3.4 ± 2.80 |
| Invalid awards blocked | 1.8 ± 1.17 | 2.6 ± 1.85 | 9.0 ± 2.00 | 7.0 ± 2.19 | 5.0 ± 1.67 |
| Road-block replans | 1.6 ± 0.80 | 1.6 ± 0.80 | 1.0 ± 0.89 | 2.0 ± 1.41 | 2.2 ± 1.60 |
| Escalations (age > 45 s) | 0 | 0 | 2.4 ± 0.80 | 0.8 ± 0.75 | 0.6 ± 1.20 |
| Abandoned after retry limit | 0.2 ± 0.40 | 0 | 0 | 0.2 ± 0.40 | 0.2 ± 0.40 |
| Medical support requests handled | 3.6 ± 1.50 | 3.6 ± 1.50 | 3.4 ± 1.36 | 3.6 ± 1.62 | 4.8 ± 1.17 |
| Resupply requests | 1.4 ± 1.02 | 1.4 ± 1.02 | 2.2 ± 1.60 | 1.8 ± 0.40 | 1.8 ± 1.33 |
| Water used (units) | 287.2 ± 86.7 | 288.7 ± 81.0 | 407.4 ± 103.7 | 424.9 ± 89.1 | 409.5 ± 100.0 |
| Medical supplies used | 21.0 ± 4.36 | 20.9 ± 4.41 | 27.9 ± 6.42 | 26.3 ± 5.00 | 29.9 ± 4.17 |

### 4.1 Experiment 1 — Normal operation

All five baseline runs resolved every emergency (100 %). Mean response time was 2.50 s and mean completion time 12.84 s; 97.4 % of incidents received their first unit within 10 s. Each run handled 16–26 incidents, including 2–6 follow-up medical incidents requested by rescue teams. The trace shows the full negotiation cycle: a new fire is reported by the city environment, the coordinator announces a CFP to all idle firefighters, bids arrive with utilities, the auction closes after 1.2 s and the winner is awarded; a severity-3 fire at Central Plaza receives a second firefighter through a support auction ("Request for a support unit on F-1 … 1 unit already working"). Blocked roads caused 1–3 live replans per run. Bids are human-readable with their reasons, and each agent's inspector shows its current reasoning and recent decisions.

In the browser, a normal run with seed 101 completed 26/26 incidents at t = 80.7 s with average response 2.43 s, 225 control messages, 57.5 % utilization, 0 failures, 542 readable event-log entries (`docs/screenshots/02-normal-operation.png`, `03-incident-inspector.png`, `04-normal-finished-dashboard.png`). The incident inspector in `03-incident-inspector.png` shows R-1 Collapse / Trapped at South School: severity 3, two required units, Rescue Alpha (utility 39.1) and Rescue Beta (utility 39.5) both assigned, progress 31 % and a five-line history; this is the multi-unit collaboration in action. `05-history-comparison.png` shows the History tab comparing the current run with the historical average of six baseline runs. `10-focus-mode.png` shows the clean 3D view with communication arcs and speech bubbles; `01-initial.png` shows the ready state.

Representative lines from `results/logs/baseline-sample.log`:

```
[   2.4s] message    C-1   → Medical Alpha: Assignment decision: M-1 awarded (winning utility 30.1)
[   5.5s] decision   C-1   Support request R-1 (priority 30.6) → Rescue Beta
[  15.3s] message    R-2   → Emergency Coordinator: Requested medical support at South School for R-1
[  15.6s] support    C-1   Rescue Beta requested medical support at South School; dispatching a medical team (M-3)
[  18.0s] adaptation FF-2  Route to F-4 replanned after road block
```

### 4.2 Experiment 2 — Failure and recovery

At t = 25 s an active firefighter is disabled. The failure configuration faces the same emergency schedule as the baseline for each seed. In every run the coordinator detected the failure after the 3 s heartbeat timeout (t = 27.4 s in seed 101), reassigned exactly one unfinished task through the Contract Net, received the replacement bid, and repaired the failed agent after 15 s; all five runs again completed 100 % of incidents.

Paired comparison with the baseline (same seed):

| Seed | Completion time baseline → failure (s) | Response time baseline → failure (s) |
|---|---|---|
| 101 | 12.72 → 14.00 (+1.28) | 2.43 → 3.42 (+0.99) |
| 202 | 13.69 → 15.06 (+1.37) | 2.49 → 2.64 (+0.15) |
| 303 | 15.29 → 15.50 (+0.21) | 3.98 → 2.97 (−1.01) |
| 404 | 11.34 → 12.36 (+1.02) | 2.02 → 1.97 (−0.05) |
| 505 | 11.15 → 13.37 (+2.22) | 1.59 → 2.85 (+1.26) |
| Mean | 12.84 → 14.06 (+1.22, +9.5 %) | 2.50 → 2.77 (+0.27, +10.8 %) |

Completion time increased in all five paired seeds: losing one firefighter adds reassignment and replacement travel time. Mean response time rose by 10.8 %, but only in three seeds (101, 202, 505); in seeds 303 and 404 the reassigned incident was answered slightly faster than in the baseline because the remaining unit was closer, so the seed-level effect is not uniform. The mean response-effectiveness value fell from 97.4 % to 95.5 %, and the number of control messages rose slightly (182.8 → 190.2) from the failure broadcast and the extra auction round.

Trace (`results/logs/failure-sample.log`, seed 101) — the failure is detected, the unfinished task F-4 returns to the queue, waits because no fire unit is idle, is re-announced to Firefighter Gamma, awarded, accepted, and the repaired agent returns at t = 40 s:

```
[  16.6s] message    C-1   → Firefighter Beta: Assignment decision: F-4 awarded (winning utility 7.3)
[  27.4s] failure    C-1   Agent failure detected: Firefighter Beta (heartbeat timeout)
[  27.4s] message    C-1   → All units: Failure notification: Firefighter Beta stopped responding (heartbeat timeout)
[  27.4s] recovery   C-1   Reassigning unfinished task F-4 from failed Firefighter Beta
[  27.4s] decision   C-1   F-4 waiting: no idle fire unit available
[  28.6s] decision   C-1   Support request F-5 (priority 34.8) → Firefighter Gamma
[  28.7s] message    FF-3  → Emergency Coordinator: Bid for F-4: utility 12.5, arrival in 4.7 s
[  29.6s] message    C-1   → Firefighter Gamma: Assignment decision: F-4 awarded (winning utility 12.5)
[  29.8s] task       FF-3  Accepted F-4 (fire at Southwest Houses); en route
[  40.0s] recovery   ENV   Firefighter Beta repaired and back in service
[  40.3s] recovery   C-1   Firefighter Beta is back online
```

Live browser evidence: `06-failure-agent-recovering.png` shows the fault run at t = 33.8 s with Firefighter Beta in state FAILED / Unavailable, failures 1/1, 6/8 agents active, and the inspector's recent decisions listing the reassigned task and a road-block replan; `07-failure-recovery-log.png` shows the Recovery filter with entries at 27.4 s (task reassigned), 40.0 s (agent repaired) and 40.3 s (back online); `08-failure-finished.png` shows the completed run (100 %, failures 1, recovered 1, failed tasks 1, repaired Firefighter Beta idle with a full tank). In the live run, Firefighter Beta rejoined the pool and continued to receive and complete tasks until the end of the run.

### 4.3 Experiment 3 — Scalability under high load

Experiment 3 compares three team sizes under the same 2× emergency rate: 6 agents (1C 2FF 1R 2M), 8 agents (1C 3FF 2R 2M) and 10 agents (1C 4FF 3R 2M).

| Metric (5 runs, 2× load) | Small 6 | High load 8 | Scaled 10 |
|---|---|---|---|
| Emergencies created | 25.2 ± 1.72 | 26.0 ± 2.19 | 28.4 ± 2.73 |
| Completion rate (%) | 100.0 | 100.0 | 100.0 |
| Avg response time (s) | 6.74 ± 1.00 | 4.25 ± 1.13 | 3.75 ± 1.74 |
| Avg completion time (s) | 23.08 ± 2.42 | 17.29 ± 2.32 | 15.13 ± 3.57 |
| Response effectiveness (% ≤ 10 s) | 76.92 ± 5.28 | 84.30 ± 9.68 | 86.30 ± 9.25 |
| Control messages | 254.2 ± 35.34 | 254.4 ± 29.79 | 290.4 ± 30.88 |
| Agent utilization (%) | 58.92 ± 6.97 | 55.84 ± 4.42 | 45.30 ± 8.06 |
| Escalations (age > 45 s) | 2.4 ± 0.80 | 0.8 ± 0.75 | 0.6 ± 1.20 |
| Utility conflicts resolved | 5.0 ± 3.16 | 3.0 ± 2.28 | 3.4 ± 2.80 |
| Invalid awards blocked | 9.0 ± 2.00 | 7.0 ± 2.19 | 5.0 ± 1.67 |
| Water used (units) | 407.4 ± 103.7 | 424.9 ± 89.1 | 409.5 ± 100.0 |

**Under-capacity team (6 agents):** completion stayed at 100 %, but the system was stressed. Mean response time was 6.74 s, completion time 23.08 s, agent utilization 58.9 %, and 2.4 incidents per run waited longer than 45 s and escalated. Only 76.9 % of incidents were reached within 10 s. When both firefighters were busy, incidents queued ("no idle fire unit available") and were announced again later; the small rescue and medical teams were also saturated (utility conflicts 5.0 per run).

**Reference team (8 agents) under 2× load versus normal load:** created incidents rose from 20.8 to 26.0 (+25 %), mean response time rose from 2.50 s to 4.25 s (+70 %), completion time from 12.84 s to 17.29 s (+35 %), utilization from 45.1 % to 55.8 %, control messages from 182.8 to 254.4 (+39 %), response effectiveness fell from 97.4 % to 84.3 %, and escalations appeared (0.8 per run). Conflicts (3.0) and invalid duplicate awards (7.0) rose as more incidents competed for the same units.

**Scaled team (10 agents) under the same 2× load:** adding two field units (one firefighter, one rescue) reduced mean response time from 4.25 s to 3.75 s (−12 %), completion time from 17.29 s to 15.13 s (−13 %), escalations from 0.8 to 0.6, and invalid duplicate awards from 7.0 to 5.0. Against the 6-agent team the improvement is larger: response time 6.74 → 3.75 s (−44 %), completion time 23.08 → 15.13 s (−34 %), effectiveness 76.9 % → 86.3 %, escalations 2.4 → 0.6 (−75 %). Utilization fell from 55.8 % to 45.3 %, which shows spare capacity for further growth. The cost is communication: control messages rose to 290.4 (+14 % over 8 agents and +14 % over 6 agents), because more idle units receive each CFP and send bids or refusals. Note that the 10-agent runs created more incidents on average (28.4 vs 26.0) because more rescue completions generated follow-up medical incidents, and the spread across seeds is wide (response time SD 1.74 s for 10 agents), so these comparisons rest on five trials and should be read with that uncertainty.

**Screenshot evidence:** `09-scaled-10-agents-high-load.png` shows the 10-agent, high-load configuration running live (10/10 agents, 8 active emergencies, CFP for a new fire F-7, multiple vehicles deployed); `11-experiments-modal.png` shows the Experiments & Analytics modal with the recorded batch and Experiment 1; `12-scalability-comparison.png` shows the Experiment 3 cards and bar charts for 6, 8 and 10 agents built from the recorded runs.

### 4.4 Emergent versus hard-coded behaviour

No agent path, assignment, timeline or outcome is scripted. The environment only generates events with a seeded random process. Everything else follows from local interactions:

- The same rules produce different assignments, routes and completion orders for different seeds (baseline completion time ranges from 11.15 s to 15.29 s; incidents from 16 to 26).
- Conflicts, reroutes, resupplies and refills are not triggered at fixed times; they occur only when local conditions arise (a hydrant is occupied when another firefighter arrives; a road block falls on an active route; a tank runs low during a long fire).
- Duplicate-award guardrails fire only when one unit happens to win two overlapping auctions; the count rises with load (1.8 → 7.0 → 9.0) without being scheduled.
- Disabling an active firefighter causes a different unit to win the re-announced task (Firefighter Gamma in seed 101), so the recovery path is the output of negotiation rather than a pre-planned hand-over.
- Cross-role follow-ups depend on which rescue incidents finish first, so the medical workload itself is an emergent consequence of rescue behaviour.

## 5. Analysis

**Completion was 100 % in all 25 runs**, so completion rate alone does not separate the configurations; the informative measures are response time, completion time, response effectiveness, utilization, escalations, conflict/guardrail counts and message volume.

- **Robustness:** the Contract Net plus heartbeats, retry limits and resource guardrails kept every run stable. Failures were always detected at the 3 s timeout, always reassigned exactly once, and the repaired agent returned and kept working.
- **Cost of a failure is modest and local:** one lost firefighter added about 1.2 s to mean completion time (+9.5 %) and 0.27 s to mean response time. The effect is visible in every seed for completion time but not for response time, because a closer remaining unit can offset the loss.
- **Load hurts latency and quality before it hurts completion:** doubling the incident rate at 8 agents raised response time by 70 % and cut response effectiveness by 13 points; escalations appeared. With 6 agents and 2× load, effectiveness fell to 76.9 % and escalations tripled relative to 8 agents.
- **Adding agents helps latency but costs communication:** 10 agents at 2× load cut response time by 44 % and escalations by 75 % relative to 6 agents, while sending 14 % more control messages. Communication overhead scales with both incident count and the number of idle capable units, because every idle unit is invited to bid.
- **Optimistic bidding is a real trade-off:** allowing agents to bid while another proposal waits gave faster response (6.74 s vs 5.28 s with 6 agents; 100 % vs 95.6 % completion in earlier tests) but produces duplicate awards that the guardrail must reject (1.8–9.0 per run). This is a concrete example of a design decision measured by experiment.
- **Communication delay is not the bottleneck at this scale:** mean delay stayed at 0.22–0.24 s in every configuration, while response times ranged from 1.6 s to 8.2 s, so queueing for idle units and travel time dominate.

## 6. Critical evaluation and limitations

1. **Single point of failure:** the coordinator is assumed always available. The failure experiment disables a field unit only. If the coordinator failed, the system would need a backup or a distributed auction protocol.
2. **Architecture choice:** the engine runs inside the browser page and the same module runs headlessly in Node for batches, so the recorded results and the live app share one source of truth; no WebSocket backend is used. A production split (engine process + WebSocket broadcast + thin clients) would be a natural next step and is not implemented.
3. **Ceiling effect on completion:** with 8 agents every run completed all incidents, and even 6 agents at 2× load reached 100 %. Harder settings (extreme 3× load, multiple simultaneous faults, coordinator loss) are available in the UI (Extreme load, manual Fail agent) but are not part of the 5-trial experiment set.
4. **Small sample size:** five seeds per configuration give wide intervals for some metrics (for example 10-agent response time 1.64–6.67 s). The conclusions about scalings are directional; more seeds would narrow the spread.
5. **Follow-up incidents change counts:** created incident totals differ across populations (20.8 baseline vs 28.4 for 10 agents at 2× load) partly because rescue completions trigger follow-up medical incidents. Comparisons across populations therefore use per-incident means (response and completion time) and rates, not raw totals.
6. **Simple world model:** a static 3×3 grid, no disconnected graphs, no victim survival model, no fire spread between buildings. Medical and rescue sites use the same work-unit abstraction as fires.
7. **Action failures rarely exceed the retry limit:** the abandon path ran in only a few trials (0–0.2 per run). The mechanism is exercised by unit tests/edge cases, not by frequent real events.
8. **Visualisation limits:** the diorama is procedural Three.js, not a Blender asset. In software-rendered browsers (the test environment) the frame rate is low; the engine clamps a slow frame to 0.25 s so a lagging tab does not jump ahead, but camera animations and speech-bubble windows appear slower than on a GPU. Speech bubbles are short summaries of the event; the full text is in the communications feed and event log.
9. **History stored in the browser:** runs are kept in `localStorage` (`aide3313-runs-v2`), so they are local to the browser profile; the bundled recorded batch can always be re-imported from `results/experiment-results.json`.

## 7. Conclusion

The project delivered a complete 3D multi-agent urban fire emergency simulation. A roster of one coordinator and seven field units plans, bids, negotiates, collaborates on large incidents, shares resources, detects failures and recovers, while a 3D diorama with vehicles, communication arcs and readable speech bubbles makes the process visible. Three controlled experiments with five seeded trials each quantify the behaviour: normal operation resolves all incidents (20.8 on average) with a mean response time of 2.50 s; one active firefighter failure at t = 25 s is always detected, reassigned and repaired, with 100 % completion and a 9.5 % increase in mean completion time; under 2× load, a 6-agent team responds in 6.74 s with 2.4 escalations per run, an 8-agent team in 4.25 s with 0.8 escalations, and a 10-agent team in 3.75 s with 0.6 escalations at the cost of 14 % more messages. The observed behaviour is emergent from local decisions, is fully logged in readable form, and can be reproduced from seeded runs in the browser or in Node.

## 8. References

- Smith, R. G. (1980). *The Contract Net Protocol: High-Level Communication and Control in a Distributed Problem Solver.* IEEE Transactions on Computers, C-29(12), 1104–1113.
- Wooldridge, M. (2009). *An Introduction to MultiAgent Systems* (2nd ed.). Wiley.
- Weiss, G. (Ed.) (2013). *Multiagent Systems* (2nd ed.). MIT Press.
- Russell, S., & Norvig, P. (2021). *Artificial Intelligence: A Modern Approach* (4th ed.). Pearson.
- Finin, T., Fritzson, R., McKay, D., & McEntire, R. (1994). *KQML as an Agent Communication Language.* CIKM '94.
- Foundation for Intelligent Physical Agents (2002). *FIPA ACL Message Structure Specification.*
- Dijkstra, E. W. (1959). *A note on two problems in connexion with graphs.* Numerische Mathematik, 1, 269–271.
- Three.js documentation. https://threejs.org/docs/
- Vite documentation. https://vitejs.dev/
- ASD-STE100 Simplified Technical English specification (writing style used for messages, logs and this report).

## Appendix A — Repository contents

| Path | Content |
|---|---|
| `index.html`, `src/style.css`, `src/main.js` | HUD, styles, UI wiring, history, modal, charts, exports |
| `src/scene.js` | Three.js diorama, vehicles, agents, comm FX, speech bubbles, picking, camera views |
| `src/sim/config.js` | Graph, sites, facilities, roles, incident specs, limits, loads, presets, experiment configs |
| `src/sim/engine.js` | Simulation engine |
| `src/sim/experiments.js` | Shared trial runner and summary |
| `src/sim/rng.js` | Seeded RNG |
| `scripts/run-experiments.mjs` | Headless batch (5 configurations × 5 seeds) |
| `results/` | `summary.csv`, `trials.csv`, `experiment-results.json`, `logs/*-sample.{log,json}` |
| `docs/architecture.md` | Architecture, message table, workflows, guardrails, metrics |
| `docs/screenshots/` | 12 evidence screenshots (see README table) |

## Appendix B — Key constants (`src/sim/config.js`)

`bidWindow 1.2 s`, `heartbeatInterval 1.0 s`, `heartbeatTimeout 3.0 s`, `repairDelay 15 s`, `recoveryPhaseTime 2.0 s`, `maxActionAttempts 2`, `resupplyWaitTimeout 25 s`, `lowWaterThreshold 35`, `lowSuppliesThreshold 2`, `refillRate 25/s`, `medicalRestock 6`, `supplyWater 65`, `supplySupplies 4`, `supplyTruckSpeed 15`, `hydrantSlots 1`, `hydrantReserve 260`, `hydrantRecover 2/s`, `waterMax 100`, `suppliesMax 8`, `SEEDS [101, 202, 303, 404, 505]`.

## Appendix C — Reproduction commands

```bash
npm install
npm run dev            # interactive simulation at http://localhost:3000
npm run experiments    # regenerate results/ (25 runs, about 0.6 s)
npm run build          # production build
```
