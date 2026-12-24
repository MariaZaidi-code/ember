# AIDE3313 — Assignment 4 Technical Report
## Urban Fire Emergency Response: a Three.js Multi-Agent Simulation with Publish–Subscribe Contract Net Coordination

**Scenario:** Urban Fire Emergency · **Agents:** 8 (base) / 12 (scaled) · **Communication:** publish–subscribe · **Coordination:** centralized Contract Net with utility bidding · **Dynamic challenges:** simultaneous emergencies, blocked roads, resource shortages, escalating incidents, stochastic action failures, active-agent crash and recovery

---

## 1. Introduction and design goals

This project implements an interactive 3D disaster-response simulation in which autonomous agents must handle emergencies that appear and change during a run. The design keeps the 3D world deliberately simple (a 3×3 road grid, eight site buildings, five facilities) so that the assessment focus is on multi-agent intelligence: observation, decision-making, communication, coordination, guardrails, recovery and measurable behaviour.

The chosen configuration is unique: **Urban Fire Emergency** with a **publish–subscribe message bus** and a **centralized Contract Net** for task allocation. All decisions are made by the agents from their local state and from messages; the 3D scene only visualises the simulation state.

**Agent roles (8-agent base):** 1 Coordinator (C-1), 3 Firefighters (FF-1…3), 2 Rescue (R-1…2), 1 Medical (M-1), 1 Logistics (L-1). The 12-agent preset adds 2 firefighters, 1 rescue and 1 medical unit. Each role has its own goal, capability, consumable resource and state set (see `docs/architecture.md`).

## 2. System architecture

The system is split into a pure simulation engine (`src/sim/engine.js`) and a rendering/UI layer (`src/scene.js`, `src/main.js`). The 3D world is a cozy low-poly town diorama built procedurally in Three.js: grass lawn and trees, pastel houses with rooftop hazards, and articulated characters that walk, face the building they work on, and fall over when they fail. No Blender file is required or included; the scene is generated in code. The engine has no DOM or Three.js dependency; the same code drives the live browser simulation and the headless batch experiments (`scripts/run-experiments.mjs`), which guarantees that the reported numbers come from exactly the code the user runs in the browser.

```
Environment ──incident.new / road.blocked──► Publish–Subscribe Bus ──► Coordinator (auctions, heartbeats, resupply queue)
                                                    ▲   │
                       cfp / award / task.* / status │   │ cfp / award / agent.failed
                                                    │   ▼
                                     Field agents (Firefighter, Rescue, Medical, Logistics)
```

All messages are structured records `{id, t, from, to, type, content}` and every non-heartbeat message is written to a timestamped event log. The coordinator maintains shared state (incident table, open auctions, resupply queue, hydrant locks); each field agent maintains private state (position, state, task, attempt counter, water/supplies, failed/silent flags, last heartbeat time, last decision). The full diagram and state machines are in `docs/architecture.md`.

### 2.1 Autonomous decision-making

When a new emergency arrives, the coordinator announces a Call for Proposals (CFP) to all idle units with the matching capability. Each agent evaluates every CFP received in the same tick with a utility function:

> `utility = 1.6 × priority − 0.22 × distance − resourceShortfallPenalty`

`priority = severity × 10 + min(20, age × 0.5)` grows with waiting time, so neglected incidents become more attractive. A firefighter with less than 12 water, or a medical unit with no supplies, refuses the bid. Each agent bids only its best option and refuses the others. After a 1.0 s bid window the coordinator awards the highest valid utility; ties go to the lower agent id. Decisions therefore change when priority, location, resources or agent availability change: the same firefighter picks a closer low-severity fire over a distant one, an ageing incident overtakes a fresh one, an idle low-water firefighter self-dispatches to a hydrant, and an idle medical unit with low supplies restocks at the Medical Store without being told to.

### 2.2 Coordination, conflict resolution and adaptation

The Contract Net resolves three kinds of conflict automatically:

1. **Task conflict:** two emergencies announced together give the same unit two CFPs. It commits to the higher-utility incident and refuses the other; the refused incident is awarded to the next bidder or re-announced after the bid window.
2. **Bidder conflict:** multiple units bid for one incident; only the highest utility receives the award.
3. **Resource conflict:** each hydrant provides one refill slot. A second firefighter waits and takes the slot when it is released.

Adaptation to the environment is continuous: blocking a road increments a road version; every en-route or restocking agent detects that its route is stale and recomputes a Dijkstra path to the same target. When a firefighter runs out of water mid-incident, it requests resupply from the coordinator; the logistics agent loads water or medical supplies at the depot and delivers them. If the resupply does not arrive within 25 s, the waiting agent falls back to self-service (nearest hydrant or medical store). Stochastic action failures set progress back by 15 %; after 2 failed attempts the agent abandons the task and reports failure so the coordinator can re-announce it.

### 2.3 Safeguards, failure detection and recovery

- **Failure detection:** field agents send `status` heartbeats every 1 s. The coordinator marks an agent failed when no heartbeat arrives for 3 s.
- **Reassignment:** an unfinished task of a failed agent returns to `pending` and is re-announced through the normal CFP process to the remaining units.
- **Repair:** a failed agent is repaired after 15 s and rejoins the pool via `agent.recovered`.
- **Validation:** a winner validates its award (alive, idle, no task, capability, route exists) and sends `refuse invalid_award` if invalid; the coordinator returns the task to the pool and counts the prevented invalid assignment.
- **Resource limits and retry limits:** tank 100, supplies 8, logistics trip cap 70 water / 4 supplies, 1 refill slot per hydrant, max 2 action attempts.

### 2.4 Monitoring and metrics

The dashboard updates about five times per second. All metrics are computed by `engine.computeMetrics()` from recorded engine state and event counters, not from manually entered values:

| Metric | Formula (from recorded events) |
|---|---|
| Completion rate | completed incidents / created incidents × 100 |
| Average response time | Σ (first assignment time − creation time) / responded incidents |
| Control messages | messages published excluding `status` heartbeats (heartbeats shown separately) |
| Agent utilization | Σ field-agent busy time / (elapsed × number of field agents) × 100; busy = en_route, working, refilling, restocking, delivering |
| Additional counters | action failures, conflicts resolved, invalid awards blocked, reroutes, escalations, resupplies delivered/requested, abandoned tasks, blocked roads, agent failures, tasks reassigned |

The chart plots emergencies created, completed and unresolved over simulated time from recorded snapshots. Each finished run is saved with configuration, population, load, fault, seed, metrics and timestamp. After **Reset**, saved runs remain and the table compares the current run with historical averages for the same configuration (Δ column). **Run 5 trials** executes five seeded headless repetitions in the page and adds them to the history.

## 3. Experimental setup

All experiments use fixed seeds `101, 202, 303, 404, 505` and 5 repetitions per configuration. The simulation step is 0.1 s; new emergencies appear until t = 65 s and a run ends when every emergency is completed or at t = 190 s (no run reached the limit). Environment randomness (spawn times, types, severities, sites, road blocks) and action-outcome randomness use separate seeded streams, so the baseline and failure configurations face the **same sequence of emergencies and road blocks**, enabling paired comparison.

| Config | Population | Load | Fault | Purpose |
|---|---|---|---|---|
| Baseline | 8 | Normal (mean spawn interval 5.5 s + bursts) | none | Normal operation |
| Failure | 8 | Normal | Active firefighter disabled at t = 25 s | Failure detection & recovery |
| High load | 8 | 2× (mean interval 3.0 s + extra bursts) | none | Scalability: workload increase |
| Scaled | 12 | 2× | none | Scalability: population increase |

Simultaneous emergency bursts (two incidents in the same tick) occur at t = 12 s and 38 s (plus 24 s and 52 s under high load), which creates genuine utility conflicts. Two roads are blocked during each run (at 0.2 s and 18 s, keeping the road graph connected).

## 4. Results

Values are mean ± standard deviation over 5 seeded runs; ranges in brackets. Raw data: `results/summary.csv`, `results/trials.csv`, `results/experiment-results.json`, sample traces in `results/logs/`.

| Metric (5 runs) | Baseline (8, normal) | Failure (8, normal, fault) | High load (8, 2×) | Scaled (12, 2×) |
|---|---|---|---|---|
| Emergencies created | 16.0 ± 2.19 [13–19] | 16.0 ± 2.19 [13–19] | 22.6 ± 1.50 [20–24] | 24.4 ± 2.65 [20–28] |
| Emergencies completed | 16.0 ± 2.19 | 16.0 ± 2.19 | 22.6 ± 1.50 | 24.4 ± 2.65 |
| Completion rate (%) | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 | 100.0 ± 0.0 |
| Avg response time (s) | 3.15 ± 1.30 [1.39–5.36] | 3.42 ± 1.36 [1.39–5.36] | 7.40 ± 1.54 [5.60–9.87] | 1.97 ± 0.38 [1.54–2.54] |
| Avg completion time (s) | 13.28 ± 1.30 [11.38–15.34] | 14.56 ± 1.35 [12.88–16.18] | 17.88 ± 2.33 [15.79–22.00] | 11.07 ± 1.59 [9.78–14.17] |
| Control messages | 126.6 ± 11.46 [109–142] | 131.0 ± 13.62 [108–148] | 186.6 ± 13.60 [167–203] | 248.2 ± 18.94 [218–277] |
| Agent utilization (%) | 35.3 ± 6.07 [27.8–45.8] | 37.8 ± 6.05 [30.5–47.8] | 44.2 ± 4.28 [37.9–49.1] | 31.6 ± 5.76 [24.6–41.7] |
| Agent failures / tasks reassigned | 0 / 0 | 1.0 / 1.0 (every run) | 0 / 0 | 0 / 0 |
| Conflicts resolved | 2.0 ± 0.0 | 2.4 ± 0.49 | 6.4 ± 2.15 | 9.2 ± 1.33 |
| Action failures (retry/setback) | 3.0 ± 1.26 | 3.0 ± 1.26 | 4.0 ± 2.19 | 4.2 ± 2.23 |
| Resupplies delivered / requested | 0.6 / 0.6 | 0.6 / 0.6 | 1.4 / 1.4 | 1.0 / 1.0 |
| Road-block reroutes | 2.0 ± 0.63 | 2.0 ± 0.63 | 0.8 ± 0.40 | 0.8 ± 0.40 |
| Incidents escalated (age > 45 s) | 0 | 0 | 1.2 ± 0.75 | 0 |
| Abandoned after retry limit | 0 | 0 | 0 | 0 |

### 4.1 Experiment 1 — Normal operation

All 16 emergencies (mean) were resolved through CFP negotiation. Every emergency received proposals from the idle units of the needed role (except when all units of a role were busy, in which case the incident waited and was re-announced). The browser run with seed 101 is shown in `docs/screenshots/02-normal-operation.png`, `03-normal-midrun.png` and `04-normal-finished-dashboard.png`: 19 emergencies created, 19 completed (100 %), average response 3.53 s, 142 control messages, agent utilization 45.8 %, 2 utility conflicts resolved, 4 action-failure setbacks, 2 reroutes, 2 blocked roads. `09-focus-mode.png` shows the same 3D world with the dashboard panels hidden (Focus button). The trace in `results/logs/baseline-sample.log` shows the complete cycle for pairs of simultaneous fires at t = 12 s: all three firefighters receive both CFPs, each commits to the higher-utility fire and refuses the other, the coordinator awards both fires to different units, and the second fire is re-announced to the remaining idle firefighter.

### 4.2 Experiment 2 — Failure and recovery

At t = 25 s an **active** firefighter is disabled (no longer working, no heartbeats). The fault is injected only while the target is in a busy state, so pending work always exists. The failure configuration faces the same 16 emergencies as the baseline (paired seeds). In every run the coordinator detected the failure after the 3 s heartbeat timeout, reassigned exactly one unfinished task, and the run still finished with 100 % completion. Compared with the baseline, average response time rose from 3.15 s to 3.42 s (+8.6 %) and average completion time from 13.28 s to 14.56 s (+9.6 %). Completion time increased in all 5 paired seeds; response time increased in seeds 101 and 404, and in the other three seeds the remaining firefighters absorbed the reassigned work without a change in average response time (the 5-run mean still rises because the reassigned incident was the costly one in those seeds). Sample trace (`results/logs/failure-sample.log`):

```
[  12.0s] conflict   FF-1  Declined F-3: committed to F-2 (utility conflict resolved)
[  19.9s] failure    FF-1  Action failed on F-2 (attempt 1); progress set back 12.8
[  25.0s] env        ENV   Fault injected: FF-3 (state en_route, task F-4) stopped responding
[  27.4s] failure    C-1   Agent failure detected: FF-3 (heartbeat timeout)
[  27.4s] recovery   C-1   Reassigning unfinished task F-4 from failed FF-3
[  27.4s] message    C-1   → FF-1 [cfp] {"incidentId":"F-4", ...}   (also → FF-2)
[  28.4s] decision   C-1   Award F-4 (fire, priority 34.4) to FF-1; bids: FF-1:44.9, FF-2:40.0
[  40.0s] recovery   ENV   FF-3 repaired and back in service
[  40.1s] recovery   C-1   FF-3 is back online
[  45.7s] conflict   FF-1  HYD1 busy (held by FF-2); waiting for refill slot
[  45.8s] conflict   FF-1  Refill slot at HYD1 granted; resource conflict resolved
```

The screenshot `docs/screenshots/06-failure-recovery-log.png` shows the same sequence live in the UI at t = 28.0 s with the dashboard reporting `FAILURES / REASSIGNED 1 / 1`; `07-failure-finished.png` shows the repaired FF-3 working again on F-9 and the run ending with 19/19 completed.

### 4.3 Experiment 3 — Scalability and workload

**Workload (8 agents, 2× emergencies):** emergencies created increased by 41 % (16.0 → 22.6) while capacity stayed fixed. Completion remained 100 % but the system was clearly stressed: average response time more than doubled (3.15 → 7.40 s, +135 %), average completion time rose 35 % (13.28 → 17.88 s), agent utilization rose from 35.3 % to 44.2 %, control messages rose from 126.6 to 186.6 (+47 %), and resolved conflicts tripled to 6.4 per run. Under this load, 1.2 incidents per run on average (range 0–2) waited more than 45 s and escalated in severity, which raised their priority and pulled units away from lower-priority work; the escalation mechanism and resource limits kept the system stable (no run timed out).

**Population (12 agents, same 2× load):** adding 4 field units restored performance: average response time fell from 7.40 s to 1.97 s (−73 %), average completion time fell from 17.88 s to 11.07 s (−38 %), and escalation dropped to 0 even though 24.4 emergencies were created on average. Utilization fell back to 31.6 %, meaning the extra capacity is available for larger loads. The cost is more communication: control messages increased by 33 % (186.6 → 248.2) because more idle units receive each CFP and send proposals or refusals; conflicts resolved also rose to 9.2 per run, which is expected when more units evaluate the same incidents simultaneously.

**Screenshot evidence:** `docs/screenshots/05-history-comparison.png` shows the Compare tab with the live current-run vs historical-average table in the browser after five trials; `08-scaled-12-agents-high-load.png` shows the 12-agent, high-load configuration running with concurrent fires and 12 agents in different states.

### 4.4 Emergent vs hard-coded behaviour

No agent path, assignment, timeline or outcome is scripted. The environment only generates events (incidents, road blocks, fault) with a seeded random process. Everything else follows from local interactions: agents compute utilities from their own position and resources, bid or refuse, receive awards, route on the current road graph, and react to their own resource level and to messages. The results are emergent in the sense that they cannot be derived from a single script:

- the same rule set produces different assignments, routes and completion orders for different seeds (e.g. completion time 11.38–15.34 s in the baseline);
- conflicts, reroutes and resupplies are not triggered at fixed times but occur only when the local conditions arise (e.g. a hydrant is already occupied when another firefighter arrives, as at t = 45.7 s in the failure trace);
- under load, escalation of a neglected incident changes priorities and reorders the agents' choices in later auction rounds;
- disabling an active firefighter causes a different unit to win the re-announced task, so the recovery path is the output of negotiation rather than a pre-planned hand-over.

## 5. Discussion and limitations

The experiments show that a simple utility-based Contract Net with heartbeats and resource guardrails is robust for this scenario: all 80 runs completed every emergency. The main costs of the approach are communication overhead (control messages scale with both incident count and number of idle agents, since every idle capable unit is invited to bid) and the centralized coordinator, which is a single point of failure not covered by this implementation. The coordinator is assumed always available; the failure experiment disables a field unit only.

Other limitations: (1) the road network is a small static 3×3 grid, so rerouting is cheap and disconnected graphs do not occur; if a target were unreachable, the current fallback returns the task as failed rather than dispatching a road-clearing task. (2) Medical casualties and rescue sites use the same work-unit abstraction as fires; treatment quality or victim survival are not modelled. (3) Action failures use a fixed probability (about 3.5 % per 0.1 s step of work), so the retry limit was never exceeded in the reported trials and the abandon/re-assign path was exercised only in ad-hoc tests. (4) Invalid-award prevention is implemented and counted, but in normal runs the coordinator's validity filter and the agents' single-bid rule prevent stale awards, so the counter stayed at 0; the guardrail path is best demonstrated with the manual Disable button while an agent is paused between bid and award. (5) Utilization counts only active field time; waiting for resupply and waiting for a hydrant slot are treated as idle, which slightly understates busy time under contention. (6) Randomness is seeded and reproducible, but the number of incidents and completion times vary with the seed, so single runs should not be compared; the reported comparisons use five repetitions and means with standard deviations.

## 6. Conclusion

The project delivered an end-to-end 3D multi-agent disaster-response simulation. Agents with distinct roles and private state observe their environment, bid for emergencies through a publish–subscribe Contract Net, resolve utility and resource conflicts, adapt to blocked roads and supply shortages, detect and recover from an active-agent crash, and report live event-derived metrics against historical averages. The experiments quantify the cost of workload growth (response time +135 % at 2× load with 8 agents), the effect of a single active-agent failure (+8.6 % response time, task reassigned, completion preserved) and the benefit of a larger population (−73 % response time at 2× load with 12 agents), and demonstrate that the observed behaviour is emergent from local decisions rather than pre-programmed animation.
