# AIDE3313 — Assignment 4 Technical Report

## 3D Multi-Agent Urban Fire Emergency Response Simulation (Three.js)

**Scenario:** Urban Fire Emergency (fires, collapses, trapped people, medical casualties, follow-up casualties). **Agents:** 8 primary (1 Emergency Coordinator `C-1`, 3 Firefighters `FF-1..3`, 2 Rescue `R-1..2`, 2 Medical `M-1..2`); presets for 6, 10 and 12. **Communication:** publish–subscribe broker with priority classes, seeded delays and human-readable messages. **Coordination:** centralized Contract Net with utility bidding, multi-unit support auctions and cross-role support requests. **Dynamic challenges:** emergency bursts, blocked roads, limited hydrant reserves and water tanks, medical supplies, stochastic action failures, severity escalation, active-agent crash and repair.

## 1. Introduction and design goals

An interactive 3D disaster-response simulation in which autonomous agents handle emergencies that appear, grow and change during a run. The 3D world is kept readable (a 3×3 road grid, eight site buildings, six facilities) so assessment focuses on multi-agent behaviour: observation, decision-making, communication, negotiation, collaboration, guardrails, recovery and measurable results.

The configuration is unique: **Urban Fire Emergency** with a **publish–subscribe message bus** and a **centralized Contract Net**. No agent follows a scripted path, assignment or dialogue. The environment only generates events with a seeded random process; positions, bids, awards, route choices, refills, resupplies, reassignments and completion times are all outputs of local agent decisions and message exchange. The 3D scene only visualises simulation state.

| Id | Agent | Goal | Capability | Consumable | Base |
|---|---|---|---|---|---|
| C-1 | Emergency Coordinator | Resolve all emergencies fairly and quickly | — | — | Emergency HQ |
| FF-1..3 | Firefighters Alpha–Gamma | Extinguish fires, protect the city | fire | water 0–100 | Fire Station |
| R-1..2 | Rescue Alpha–Beta | Clear collapses, free trapped people | rescue | — | Supply Depot |
| M-1..2 | Medical Alpha–Beta | Treat casualties | medical | supplies 0–8 | Medical Store |

There is no logistics agent. A **supply truck** is a non-agent vehicle dispatched by the coordinator when a unit requests water or supplies. Other presets scale the field roles: 6 = 1C 2FF 1R 2M, 10 = 1C 4FF 3R 2M, 12 = 1C 5FF 4R 2M. Agents display the phases IDLE, OBSERVING, PLANNING, NEGOTIATING, ASSIGNED, MOVING, EXECUTING, WAITING, FAILED, RECOVERING and COMPLETED in the inspector and directory.

## 2. System architecture

Three layers (full diagram in `docs/architecture.md`): (1) **Simulation engine** (`src/sim/engine.js`, pure JavaScript, no DOM or Three.js): environment, road graph, incidents, agents, message broker, Contract Net, supply truck, hydrants, failure detection, metrics. (2) **UI controller** (`src/main.js`): top bar, city overview KPIs and chart, active emergencies, agent directory, agent and incident inspectors, readable event log with filters, communications feed, timeline, task progress, history comparison, field controls, camera views, experiments modal, exports. (3) **Three.js view** (`src/scene.js`): procedural low-poly rescue town diorama — grass island with trees, 3×3 road grid, eight site buildings with rooftop hazard markers, fire station, emergency HQ, supply depot, medical store, hydrants, articulated characters, role vehicles and the supply truck, fires, road-block barriers, selection highlights, communication arcs and speech bubbles.

The same `Simulation` class runs in the browser and headlessly in Node (`src/sim/experiments.js`, `scripts/run-experiments.mjs`), so recorded numbers come from exactly the code the user runs. A browser run of the baseline configuration with seed 101 produced 26/26 completed, average response 2.43 s, 225 control messages and 57.5 % utilization; the headless baseline trial with seed 101 produced the same values. The failure configuration matched in the same way (seed 101: 3.42 s, 231 messages, 55.8 %).

**Blender note.** Blender cannot run in this cloud workspace (no installation, no GUI, no root), so the diorama is generated procedurally in Three.js. The models and animation logic are built from simple geometry that can be exported as `.glb` and opened in Blender if a `.blend` file is required. No `.blend` file is claimed or included.

### 2.1 Environment

3×3 road grid (9 nodes, 12 named edges); blocked roads removed, Dijkstra reroutes agents and the supply truck. Eight sites (North Market, East Tower, West Clinic, Central Plaza, Riverside Mall, South School, Southwest Houses, Southeast Offices) of types fire/rescue/medical; six facilities (Emergency HQ, Hydrant West, Hydrant East, Supply Depot, Medical Store, Fire Station). Incidents: fire needs water (0.45 per work unit), medical needs supplies (0.08), rescue needs a rescue kit. Work = base + per-severity × severity. Priority = `severity × 10 + min(20, age × 0.5)`. Severity-3 fire/rescue incidents need two units. A rescue unit finishing a severity-≥2 incident sends `support.request` and the coordinator creates a follow-up medical incident at the same site. Two roads are blocked per run (0.2 s and ~18 s) plus the **Block road** button. Resources: water tank 100 (refill 25/s), hydrant reserve 260 (recovery 2/s, one refill slot each), medical supplies 8 (restock 6), supply truck 65 water or 4 supplies at speed 15, resupply wait timeout 25 s with self-service fallback. Escalation at 45 s; stochastic action failures with retry limit 2; fault injection at t = 25 s (or **Fail agent** button).

### 2.2 Communication

All messages go through a publish–subscribe broker (`publish`, `deliverDue`, `deliver`) delivered to inboxes (agent id, `role:<role>` or `all`). A record holds `{id, t, from, to, type, content, priority, incidentId, status, text, delay, deliverAt}`. Delay: critical 0.08 s, high 0.12 s, normal 0.20 s base plus seeded uniform 0–0.24 s; measured average 0.22–0.24 s. Heartbeats (`status`, every 1 s) use a fast path, are never logged and are excluded from the control-message count. Types: `incident.new`, `road.blocked`, `cfp`, `proposal`, `award`, `award.accepted`, `refuse`, `task.complete`, `task.failed`, `support.request`, `resupply.request`, `resupply.delivered`, `resupply.completed`, `agent.failed`, `agent.recovered`, `status`. `describeMessage()` converts every record to one plain sentence shown in the feed, log, timeline, speech bubbles and exports; structured `content` stays internal in `results/logs/*.json`.

### 2.3 Autonomous decision-making

When an incident is pending, the coordinator opens a Call for Proposals to every idle, alive unit of the matching role and opens an auction (bid window 1.2 s). Each agent evaluates every CFP it received:

> `utility = 1.6 × priority − 0.22 × distance − shortfallPenalty`

`shortfallPenalty` is `max(0, waterNeeded − water) × 0.12` for fires and `max(0, suppliesNeeded − supplies) × 1.2` for medical incidents. A firefighter with less than 12 water, or a medical unit with no supplies, cannot bid. The agent bids only its best option and refuses the others with a readable reason. The decision text stored in the inspector explains the bid. Idle agents also act without orders: a firefighter below 35 water drives to the nearest hydrant with reserve; a medical unit below 2 supplies restocks at the Medical Store; a working unit that runs low requests resupply from the coordinator, which dispatches the supply truck.

### 2.4 Coordination, conflicts and collaboration

1. Task (utility) conflict: when two incidents are announced together, the same unit receives two CFPs in the same tick. It bids the higher-utility one and refuses the other; the refused incident gets the next bidder or is re-announced.
2. Bidder conflict: several units bid for one incident; after 1.2 s only the highest valid utility receives the award (tie → lower id).
3. Resource conflict: a second firefighter at a busy hydrant waits (`refill_wait`, phase WAITING). When the slot is released, the waiting agent takes it; the conflict and resolution are logged and counted.
4. Stale / duplicate award (guardrail): an agent may bid in successive auctions while its first proposal waits. If it wins two, the second award reaches a busy agent and is rejected with `refuse invalid_award`. Fires regularly (mean 1.8 per baseline run, 7.0 under 8-agent high load, 9.0 with 6 agents). Blocking new bids while a proposal waits was tried and reverted (slowed response to 5.28 s with 6 agents, completion 95.6 %); the optimistic-bid-plus-guardrail design is faster.
5. Multi-unit collaboration: for a fire or rescue incident with severity 3, the coordinator awards the first unit, then opens a support auction to fill the second seat. Two units work the same incident; each has its own route and water.
6. Cross-role support: finishing a serious rescue triggers a medical follow-up incident, so rescue teams indirectly increase the medical workload.

Screenshot evidence: `13-conflict-resolution.png` shows the event log filtered to Conflicts with two resolved conflicts (a firefighter and a medical agent each declined a lower-utility incident in favour of their committed one).

### 2.5 Failure detection, recovery and safeguards

Detection: field agents publish a heartbeat every 1 s. If no heartbeat arrives for 3 s, the coordinator marks the agent failed, logs the failure, broadcasts `agent.failed`, releases its hydrant slot and removes it from the incident it held. Reassignment: if the failed agent was the last unit on the incident, the incident returns to `pending` and is re-announced through the normal CFP process; if another unit still works on it, a replacement support auction opens. Repair: after 15 s the agent is repaired, enters RECOVERING for 2 s, then returns to IDLE. Other guardrails: award validation (agent and incident state, route exists, capability match, not already on the incident); retry limit 2 with progress setback; resource caps (tank 100, supplies 8, truck cargo, hydrant reserve, one refill slot); resupply timeout 25 s with self-service fallback; route replanning on road-block version changes.

### 2.6 Monitoring, metrics and interfaces

The engine computes metrics from recorded events and state (`computeMetrics()`): completion rate, average response time, average completion time, response effectiveness (share of incidents first assigned within 10 s), control messages, average communication delay, utilization overall and per agent/role, failures detected, recoveries, tasks reassigned, failed tasks, action failures, conflicts resolved, invalid assignments, replans, escalations, abandoned tasks, no-bid auctions, blocked roads, resupply requests/delivered, support requests, water used and supplies used. The UI is a command center: top bar (status, simulated time, active agents, active incidents, focus mode, Experiments); left panel (city overview KPIs, created/completed/open chart, active emergencies, agent directory, field controls, camera views, Focus); center 3D diorama; right panel (agent inspector, incident inspector, event log with filters and Export, History tab); bottom-center panel (Communications, Timeline, Task progress); dock (Agents, Load, Fault @25s, Seed, Speed, Run 5 trials); Experiments modal (three experiments, recorded repetitions, summary cards, per-trial table, bar charts, Repeat 5 trials / Run 1 trial / Open in city, Import recorded batch, Export results CSV / JSON). All live values update from the running simulation; no number is hard-coded in the UI. Runs are saved to `localStorage` when finished and survive Reset. The History tab shows current versus historical average with deltas for the same configuration.

## 3. Experimental setup

All experiments use fixed seeds **101, 202, 303, 404, 505** and **5 repetitions** per configuration, run headlessly by `npm run experiments` (25 runs in total, about 0.6 s). Step 0.1 s; new emergencies appear until t = 65 s; a run ends when every emergency is completed or at t = 190 s (no run reached the limit). Environment events, action outcomes and communication delays use separate seeded streams so configurations face the same emergency schedule per seed; incident totals differ slightly across populations because follow-up medical incidents from rescue teams depend on rescue behaviour. Two roads are blocked per run at 0.2 s and 18 s, and simultaneous emergency bursts at 12 s and 38 s create genuine utility conflicts (more bursts under high load).

| Key | Experiment | Agents (C/FF/R/M) | Load | Fault | Purpose |
|---|---|---|---|---|---|
| `baseline` | 1 Normal operation | 8 (1/3/2/2) | Normal, mean interval 5.5 s | none | Reference behaviour |
| `failure` | 2 Failure and recovery | 8 (1/3/2/2) | Normal | firefighter index 1 disabled at t = 25 s | Detection, reassignment, repair |
| `small6` | 3 Scalability | 6 (1/2/1/2) | High 2×, mean interval 3.0 s | none | Under-capacity team |
| `highload` | 3 Scalability | 8 (1/3/2/2) | High 2× | none | Reference team under stress |
| `medium10` | 3 Scalability | 10 (1/4/3/2) | High 2× | none | Scaled team under stress |

Raw data: `results/summary.csv`, `results/trials.csv`, `results/experiment-results.json`; sample traces: `results/logs/{baseline,failure,highload,small6,medium10}-sample.{log,json}`. The requirement of at least 5 trials per experiment is met: all five configurations run 5 seeded trials.

## 4. Results

Values are mean ± standard deviation over 5 seeded runs. Raw data and per-trial values are in `results/`.

| Metric (5 runs) | Baseline 8, normal | Failure 8, normal, fault | Small 6, 2× | High load 8, 2× | Scaled 10, 2× |
|---|---|---|---|---|---|
| Emergencies created | 20.8 ± 3.87 | 20.8 ± 3.87 | 25.2 ± 1.72 | 26.0 ± 2.19 | 28.4 ± 2.73 |
| Completion rate (%) | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 |
| Avg response time (s) | 2.50 ± 0.81 | 2.77 ± 0.47 | 6.74 ± 1.00 | 4.25 ± 1.13 | 3.75 ± 1.74 |
| Avg completion time (s) | 12.84 ± 1.54 | 14.06 ± 1.14 | 23.08 ± 2.42 | 17.29 ± 2.32 | 15.13 ± 3.57 |
| Response effectiveness (% ≤ 10 s) | 97.38 ± 3.39 | 95.48 ± 2.55 | 76.92 ± 5.28 | 84.30 ± 9.68 | 86.30 ± 9.25 |
| Control messages | 182.8 ± 35.29 | 190.2 ± 34.59 | 254.2 ± 35.34 | 254.4 ± 29.79 | 290.4 ± 30.88 |
| Avg comm delay (s) | 0.23 ± 0.01 | 0.23 ± 0.01 | 0.24 ± 0.01 | 0.23 ± 0.01 | 0.24 ± 0.00 |
| Agent utilization (%) | 45.14 ± 7.05 | 46.72 ± 5.49 | 58.92 ± 6.97 | 55.84 ± 4.42 | 45.30 ± 8.06 |
| Failures detected / recovered | 0 / 0 | 1.0 / 1.0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Tasks reassigned | 0.2 ± 0.40 | 1.0 ± 0.00 | 0 | 0.2 ± 0.40 | 0.2 ± 0.40 |
| Utility conflicts resolved | 0.8 ± 0.98 | 1.0 ± 1.26 | 5.0 ± 3.16 | 3.0 ± 2.28 | 3.4 ± 2.80 |
| Invalid awards blocked | 1.8 ± 1.17 | 2.6 ± 1.85 | 9.0 ± 2.00 | 7.0 ± 2.19 | 5.0 ± 1.67 |
| Road-block replans | 1.6 ± 0.80 | 1.6 ± 0.80 | 1.0 ± 0.89 | 2.0 ± 1.41 | 2.2 ± 1.60 |
| Escalations (age > 45 s) | 0 | 0 | 2.4 ± 0.80 | 0.8 ± 0.75 | 0.6 ± 1.20 |
| Water used (units) | 287.2 ± 86.7 | 288.7 ± 81.0 | 407.4 ± 103.7 | 424.9 ± 89.1 | 409.5 ± 100.0 |
| Medical supplies used | 21.0 ± 4.36 | 20.9 ± 4.41 | 27.9 ± 6.42 | 26.3 ± 5.00 | 29.9 ± 4.17 |

### 4.1 Experiment 1 — Normal operation

All five baseline runs resolved every emergency (100 %). Mean response time was 2.50 s and mean completion time 12.84 s; 97.4 % of incidents received their first unit within 10 s. Each run handled 16–26 incidents, including 2–6 follow-up medical incidents requested by rescue teams. Blocked roads caused 1–3 live replans per run. The incident inspector in `03-incident-inspector.png` shows R-1 Collapse / Trapped at South School: severity 3, two required units, Rescue Alpha (utility 39.1) and Rescue Beta (utility 39.5) both assigned, progress 31 % — multi-unit collaboration in action. `05-history-comparison.png` shows the History tab comparing the current run with the historical average. `01-initial.png` shows the ready state; `10-focus-mode.png` the clean 3D view with communication arcs and speech bubbles.

### 4.2 Experiment 2 — Failure and recovery

At t = 25 s an active firefighter is disabled. In every run the coordinator detected the failure after the 3 s heartbeat timeout (t = 27.4 s in seed 101), reassigned exactly one unfinished task through the Contract Net, received the replacement bid, and repaired the failed agent after 15 s; all five runs again completed 100 % of incidents.

| Seed | Completion time baseline → failure (s) | Response time baseline → failure (s) |
|---|---|---|
| 101 | 12.72 → 14.00 (+1.28) | 2.43 → 3.42 (+0.99) |
| 202 | 13.69 → 15.06 (+1.37) | 2.49 → 2.64 (+0.15) |
| 303 | 15.29 → 15.50 (+0.21) | 3.98 → 2.97 (−1.01) |
| 404 | 11.34 → 12.36 (+1.02) | 2.02 → 1.97 (−0.05) |
| 505 | 11.15 → 13.37 (+2.22) | 1.59 → 2.85 (+1.26) |
| Mean | 12.84 → 14.06 (+1.22, +9.5 %) | 2.50 → 2.77 (+0.27, +10.8 %) |

Completion time increased in all five paired seeds. Mean response time rose by 10.8 %, but only in three seeds; in seeds 303 and 404 the reassigned incident was answered slightly faster because the remaining unit was closer. The mean response-effectiveness value fell from 97.4 % to 95.5 %, and control messages rose slightly (182.8 → 190.2) from the failure broadcast and the extra auction round.

Live browser evidence: `06-failure-agent-recovering.png` shows the fault run at t = 33.8 s with Firefighter Beta in state FAILED / Unavailable, failures 1/1, 6/8 agents active, and the inspector's recent decisions listing the reassigned task and a road-block replan; `07-failure-recovery-log.png` shows the Recovery filter with entries at 27.4 s (task reassigned), 40.0 s (agent repaired) and 40.3 s (back online); `08-failure-finished.png` shows the completed run (100 %, failures 1, recovered 1, failed tasks 1, repaired Firefighter Beta idle with a full tank).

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

- Under-capacity team (6 agents): completion stayed at 100 %, but the system was stressed. Mean response time was 6.74 s, completion time 23.08 s, utilization 58.9 %, and 2.4 incidents per run waited longer than 45 s and escalated. Only 76.9 % of incidents were reached within 10 s. When both firefighters were busy, incidents queued ("no idle fire unit available") and were announced again later.
- Reference team (8 agents) under 2× load versus normal load: created incidents rose from 20.8 to 26.0 (+25 %), mean response time rose from 2.50 s to 4.25 s (+70 %), completion time from 12.84 s to 17.29 s (+35 %), utilization from 45.1 % to 55.8 %, control messages from 182.8 to 254.4 (+39 %), response effectiveness fell from 97.4 % to 84.3 %, and escalations appeared (0.8 per run).
- Scaled team (10 agents) under the same 2× load: adding two field units (one firefighter, one rescue) reduced mean response time from 4.25 s to 3.75 s (−12 %), completion time from 17.29 s to 15.13 s (−13 %), escalations from 0.8 to 0.6, and invalid duplicate awards from 7.0 to 5.0. Against the 6-agent team the improvement is larger: response time 6.74 → 3.75 s (−44 %), completion time 23.08 → 15.13 s (−34 %), effectiveness 76.9 % → 86.3 %, escalations 2.4 → 0.6 (−75 %). Utilization fell from 55.8 % to 45.3 %, showing spare capacity for further growth. The cost is communication: control messages rose to 290.4 (+14 %), because more idle units receive each CFP and send bids or refusals. Note that the 10-agent runs created more incidents on average (28.4 vs 26.0) because more rescue completions generated follow-up medical incidents, and the spread across seeds is wide (response time SD 1.74 s for 10 agents), so these comparisons rest on five trials and should be read with that uncertainty.

Screenshot evidence: `09-scaled-10-agents-high-load.png` shows the 10-agent, high-load configuration running live; `11-experiments-modal.png` shows the Experiments & Analytics modal with the recorded batch and Experiment 1; `12-scalability-comparison.png` shows the Experiment 3 cards and bar charts for 6, 8 and 10 agents built from the recorded runs.

### 4.4 Emergent versus hard-coded behaviour

No agent path, assignment, timeline or outcome is scripted. The environment only generates events with a seeded random process. Everything else follows from local interactions: the same rules produce different assignments, routes and completion orders for different seeds (baseline completion time ranges from 11.15 s to 15.29 s; incidents from 16 to 26); conflicts, reroutes, resupplies and refills occur only when local conditions arise; duplicate-award guardrails fire only when one unit happens to win two overlapping auctions and the count rises with load (1.8 → 7.0 → 9.0) without being scheduled; disabling an active firefighter causes a different unit to win the re-announced task, so the recovery path is the output of negotiation rather than a pre-planned hand-over; cross-role follow-ups depend on which rescue incidents finish first, so the medical workload itself is an emergent consequence of rescue behaviour.

## 5. Analysis

Completion was 100 % in all 25 runs, so completion rate alone does not separate the configurations; the informative measures are response time, completion time, response effectiveness, utilization, escalations, conflict/guardrail counts and message volume.

- Robustness: the Contract Net plus heartbeats, retry limits and resource guardrails kept every run stable. Failures were always detected at the 3 s timeout, always reassigned exactly once, and the repaired agent returned and kept working.
- Cost of a failure is modest and local: one lost firefighter added about 1.2 s to mean completion time (+9.5 %) and 0.27 s to mean response time; the effect is visible in every seed for completion time but not for response time, because a closer remaining unit can offset the loss.
- Load hurts latency and quality before completion: doubling the incident rate at 8 agents raised response time by 70 % and cut response effectiveness by 13 points; escalations appeared. With 6 agents and 2× load, effectiveness fell to 76.9 % and escalations tripled relative to 8 agents.
- Adding agents helps latency but costs communication: 10 agents at 2× load cut response time by 44 % and escalations by 75 % relative to 6 agents, while sending 14 % more control messages.
- Optimistic bidding is a real trade-off: allowing agents to bid while another proposal waits gave faster response (6.74 s vs 5.28 s with 6 agents; 100 % vs 95.6 % completion in earlier tests) but produces duplicate awards that the guardrail must reject (1.8–9.0 per run).
- Communication delay is not the bottleneck at this scale: mean delay stayed at 0.22–0.24 s in every configuration, while response times ranged from 1.6 s to 8.2 s, so queueing for idle units and travel time dominate.

## 6. Critical evaluation and limitations

1. Single point of failure: the coordinator is assumed always available. The failure experiment disables a field unit only. If the coordinator failed, the system would need a backup or a distributed auction protocol.
2. Architecture choice: the engine runs inside the browser page and the same module runs headlessly in Node for batches, so the recorded results and the live app share one source of truth; no WebSocket backend is used. A production split (engine process + WebSocket broadcast + thin clients) would be a natural next step and is not implemented.
3. Ceiling effect on completion: with 8 agents every run completed all incidents, and even 6 agents at 2× load reached 100 %. Harder settings (extreme 3× load, multiple simultaneous faults, coordinator loss) are available in the UI (Extreme load, manual Fail agent) but are not part of the 5-trial experiment set.
4. Small sample size: five seeds per configuration give wide intervals for some metrics (for example 10-agent response time 1.64–6.67 s). The conclusions about scalings are directional; more seeds would narrow the spread.
5. Follow-up incidents change counts: created incident totals differ across populations (20.8 baseline vs 28.4 for 10 agents at 2× load) partly because rescue completions trigger follow-up medical incidents. Comparisons across populations therefore use per-incident means (response and completion time) and rates, not raw totals.
6. Simple world model: a static 3×3 grid, no disconnected graphs, no victim survival model, no fire spread between buildings. Medical and rescue sites use the same work-unit abstraction as fires.
7. Action failures rarely exceed the retry limit: the abandon path ran in only a few trials (0–0.2 per run). The mechanism is exercised by edge cases, not by frequent real events.
8. Visualisation limits: the diorama is procedural Three.js, not a Blender asset. In software-rendered browsers the frame rate is low; the engine clamps a slow frame to 0.25 s so a lagging tab does not jump ahead, but camera animations and speech-bubble windows appear slower than on a GPU. Speech bubbles are short summaries of the event; the full text is in the communications feed and event log.
9. History stored in the browser: runs are kept in `localStorage`, so they are local to the browser profile; the bundled recorded batch can always be re-imported from `results/experiment-results.json`.

## 7. Conclusion

The project delivered a complete 3D multi-agent urban fire emergency simulation. A roster of one coordinator and seven field units plans, bids, negotiates, collaborates on large incidents, shares resources, detects failures and recovers, while a 3D diorama with vehicles, communication arcs and readable speech bubbles makes the process visible. Three controlled experiments with five seeded trials each quantify the behaviour: normal operation resolves all incidents (20.8 on average) with a mean response time of 2.50 s; one active firefighter failure at t = 25 s is always detected, reassigned and repaired, with 100 % completion and a 9.5 % increase in mean completion time; under 2× load, a 6-agent team responds in 6.74 s with 2.4 escalations per run, an 8-agent team in 4.25 s with 0.8 escalations, and a 10-agent team in 3.75 s with 0.6 escalations at the cost of 14 % more messages. The observed behaviour is emergent from local decisions, is fully logged in readable form, and can be reproduced from seeded runs in the browser or in Node.

## 8. References

- Smith, R. G. (1980). *The Contract Net Protocol.* IEEE Transactions on Computers, C-29(12), 1104–1113.
- Wooldridge, M. (2009). *An Introduction to MultiAgent Systems* (2nd ed.). Wiley.
- Weiss, G. (Ed.) (2013). *Multiagent Systems* (2nd ed.). MIT Press.
- Russell, S., & Norvig, P. (2021). *Artificial Intelligence: A Modern Approach* (4th ed.). Pearson.
- Finin, T., Fritzson, R., McKay, D., & McEntire, R. (1994). *KQML as an Agent Communication Language.* CIKM '94.
- Foundation for Intelligent Physical Agents (2002). *FIPA ACL Message Structure Specification.*
- Dijkstra, E. W. (1959). *A note on two problems in connexion with graphs.* Numerische Mathematik, 1, 269–271.
- Three.js documentation. https://threejs.org/docs/
- Vite documentation. https://vitejs.dev/

## Appendix A — Repository contents

`index.html`, `src/style.css`, `src/main.js` (HUD, styles, UI wiring, history, modal, charts, exports); `src/scene.js` (Three.js diorama, vehicles, agents, comm FX, speech bubbles, picking, camera views); `src/sim/{config,engine,experiments,rng}.js`; `scripts/run-experiments.mjs`; `results/` (`summary.csv`, `trials.csv`, `experiment-results.json`, `logs/*-sample.{log,json}`); `docs/architecture.md`; `docs/screenshots/` (13 evidence screenshots, see README table).
