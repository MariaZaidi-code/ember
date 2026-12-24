# Agent Architecture, Communication and Coordination Workflow

This document describes the implemented system. Every module, message type and transition below exists in the code (`src/sim/engine.js`, `src/sim/config.js`, `src/ember/scene.js`, `src/ember/main.js`, `src/ember/logic.js`).

## 1. System layers

```
┌────────────────────────────────────────────────────────────────────────────────────┐
│                            Browser page (index.html)                               │
│                                                                                    │
│  ┌────────────────────────────────┐  reads sim state   ┌──────────────────────────┐ │
│  │  EMBER controller              │◄───────────────────│  Simulation engine       │ │
│  │  (src/ember/main.js + logic.js)│  every frame       │  (src/sim/engine.js)     │ │
│  │  overview · lists · inspectors │                    │  pure JS, no DOM         │ │
│  │  message feed · event log      │  selection state   │  seeded RNG streams      │ │
│  │  history table · experiments   │                    └───────────┬──────────────┘ │
│  │  modal · exports               │                                │ snapshot         │
│  └───────────────┬────────────────┘                                ▼                  │
│                  │ selection / camera commands                                      │
│  ┌───────────────▼──────────────────────────────────────────────────────────────┐  │
│  │  EMBER Three.js city view (src/ember/scene.js)                               │  │
│  │  city blocks · roads · facilities · agents · fire truck · supply truck ·     │  │
│  │  fires and incident markers · road barriers · comm arcs · speech bubbles     │  │
│  └──────────────────────────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────────────────────┘
          ▲                                              ▲
          │ same engine imported                         │ results/experiment-results.json bundled at build
┌─────────┴──────────────────┐              ┌────────────┴───────────────────────────┐
│ src/sim/experiments.js     │              │ src/sim/config.js                      │
│ runTrial · runExperiment   │              │ graph · sites · facilities · roles ·   │
│ summarize                  │              │ limits · loads · presets · experiments │
└─────────▲──────────────────┘              └────────────────────────────────────────┘
          │
┌─────────┴──────────────────────┐
│ scripts/run-experiments.mjs    │──► results/{summary.csv, trials.csv, experiment-results.json, logs/*}
└────────────────────────────────┘
```

The engine is the single source of truth. The 3D view only visualises state and turns clicks into selections; it never decides. The same `Simulation` class drives the interactive page and the 25 headless trials, so the recorded numbers come from exactly the code the user runs.

## 2. Runtime loop

```
requestAnimationFrame (src/ember/main.js)
  ├─ dt = min(0.25 s, now − lastFrame)
  ├─ if running: acc += dt · speed; repeat while acc ≥ 0.1 s and steps < 40: sim.step(0.1)
  ├─ collectNewEvents(): read new sim.messages (Scene.onMessage → beam + speech bubble)
  │                      and new sim.log entries (feed version counter)
  └─ scene.sync(sim, { now, running, speed })
       every ~180 ms: renderOverview · renderIncidents · renderAgents · renderHistoryTable
       every ~450 ms: renderInspector; renderFeed when messages or events changed
```

On reset the scene reuses the same city and agent visuals; agent and incident markers follow the new `sim` objects. When the simulation finishes (`sim.finished`), `main.js` saves one live run record to `localStorage` under `emberHistoryV2` (replacing an earlier live record with the same configuration and seed). Experiment trials are stored under `emberExperimentsV2`. Both survive **Reset**.

## 3. Agent roster, roles and phases

### Presets (`agentDefs` in `src/sim/config.js`)

| Agents | Coordinator | Firefighter | Rescue | Medical | Names |
|---|---|---|---|---|---|
| 6 | 1 | 2 | 1 | 2 | C-1; Firefighter Alpha–Beta; Rescue Alpha; Medical Alpha–Beta |
| **8 (primary)** | **1** | **3** | **2** | **2** | **C-1; Firefighter Alpha–Gamma; Rescue Alpha–Beta; Medical Alpha–Beta** |
| 10 | 1 | 4 | 3 | 2 | adds Firefighter Delta, Rescue Gamma |
| 12 | 1 | 5 | 4 | 2 | adds Firefighter Epsilon, Rescue Delta |

There is no logistics agent. A **supply truck** (`sim.supplyTruck`, non-agent vehicle) is dispatched by the coordinator when a unit requests water or supplies.

| Role | Goal | Capability | Resource | Starts at | Speed | Vehicle while moving |
|---|---|---|---|---|---|---|
| Emergency Coordinator (`C-1`) | Resolve all emergencies fairly and quickly; keep units alive | — | — | Emergency HQ | — | none |
| Firefighter | Extinguish fires, protect the city | `fire` | water tank 0–100 (refill 25/s) | Fire Station | 16 | fire truck |
| Rescue | Clear collapses and free trapped people; call medical support | `rescue` | — | Supply Depot | 14 | rescue vehicle |
| Medical | Treat casualties | `medical` | supplies 0–8 (restock 6 at Medical Store) | Medical Store | 18 | ambulance |

### Display phases (spec states)

`IDLE → OBSERVING → PLANNING → NEGOTIATING → ASSIGNED → MOVING → EXECUTING → WAITING → COMPLETED`, plus `FAILED` and `RECOVERING`. The value is stored in `agent.phase` and shown in the UI (`PHASE_LABEL`). The engine keeps a separate internal `agent.state` (`idle`, `en_route`, `working`, `refilling`, `refill_wait`, `waiting_resupply`, `restocking`, `disabled`, `recovering`) for movement and work logic. Typical mapping: idle → `IDLE` or `OBSERVING`; bidder in an auction → `NEGOTIATING`; awarded but planning → `ASSIGNED` (short) then `MOVING`; on scene → `EXECUTING`; blocked on a resource → `WAITING`; disabled → `FAILED`; repaired → `RECOVERING` → `IDLE`; finished run → `COMPLETED`.

## 4. Environment model

- **Road graph:** 3×3 grid, 9 nodes, 12 edges with street names. Blocked edges are removed from Dijkstra; `roadVersion` increments so agents and the supply truck rebuild routes.
- **Sites (8):** North Market, East Tower, West Clinic, Central Plaza, Riverside Mall, South School, Southwest Houses, Southeast Offices. Each has type `fire`, `rescue` or `medical`, a building kind and a rooftop hazard marker.
- **Facilities (6):** Emergency HQ, Hydrant West, Hydrant East, Supply Depot, Medical Store, Fire Station.
- **Incidents:** `fire` (uses water), `rescue` (no consumable, produces trapped people), `medical` (uses supplies). Work required = base + per-severity × severity. Larger fire/rescue incidents (`severity ≥ 3`) need **two units** (`unitsRequired`); medical always needs one. Priority = `severity × 10 + min(20, age × 0.5)` and grows with waiting time.
- **Follow-up collaboration:** when a rescue incident with severity ≥ 2 is completed, the rescue unit sends `support.request`; the coordinator creates a follow-up medical incident at the same building if none is active there.
- **Road blocks:** the environment blocks two roads per run (start and t ≈ 18 s, keeping the graph connected) and broadcasts `road.blocked`; the **Block road** button blocks another one.
- **Limited water:** each hydrant holds a reserve of 260 units and recovers 2 units/s. One refill slot per hydrant; a second firefighter waits (`refill_wait`, phase `WAITING`) until released. If a hydrant runs dry the waiting loop switches to the other hydrant.
- **Supplies:** medical units restock at the Medical Store when idle and low; supplies run out during treatment and trigger a resupply request.
- **Supply truck:** carries up to 65 water or 4 supplies, speed 15, follows the requester and replans on road blocks; a cancelled delivery (requester failed) is logged.
- **Escalation:** an open incident older than 45 s gets severity +1 once, raising its priority.
- **Stochastic action failures:** each working step has a small seeded chance to fail; progress is set back and the attempt counter rises. After 2 failed attempts the agent abandons the task (`task.failed`) and the coordinator re-announces it.
- **Vehicles and visuals:** field agents ride their role vehicle while `en_route` (the character is hidden), the vehicle parks beside the incident while the agent works and returns to its home base when idle. The supply truck is rendered on the roads as well.

## 5. Communication layer (publish–subscribe broker)

`sim.publish(msg)` writes a record and queues it in `sim.pending` with a delivery time; `deliverDue()` moves due records into the inboxes of all subscribers (`recipientsOf(to)`: an agent id, `role:<role>`, or `all`). Each agent drains its inbox once per tick.

```
{ id, t, from, to, type, content, priority, incidentId, status, text, delay, deliverAt }
```

- `priority`: 3 = critical, 2 = high, 1 = normal.
- **Transmission delay:** `base(priority) + U(0, 0.24) s` with base 0.08 s (critical), 0.12 s (high), 0.20 s (normal). Measured average delay is 0.22–0.24 s in every configuration.
- **Heartbeats:** `status` messages are delivered immediately on a fast path and are never logged or shown. They are excluded from the control-message count.
- **Human-readable text:** `describeMessage(m)` turns every structured record into one plain sentence stored in `m.text`. The UI (communications feed, event log, timeline, speech bubbles) and the log files use only this text. `content` remains internal for logic and JSON traces.

| Type | Priority | Sender → Receiver | Purpose |
|---|---|---|---|
| `incident.new` | 3 | ENV → C-1 | New emergency: id, type, site, severity, note |
| `road.blocked` | 3 | ENV → all | Road closed; triggers replanning |
| `agent.failed` | 3 | C-1 → all | Failure broadcast after heartbeat timeout |
| `task.failed` | 3 | agent → C-1 | Abandoned task after retry limit |
| `cfp` | 2 | C-1 → idle matching agents | Call for proposals, or support request (`support: true`) |
| `proposal` | 2 | agent → C-1 | Bid: incident id, utility, ETA |
| `refuse` | 2 | agent → C-1 | Declined bid, busy/capability decline, or `invalid_award` |
| `award` | 2 | C-1 → winning agent | Assignment with winning utility |
| `award.accepted` | 2 | agent → C-1 | Confirmation after validation |
| `task.complete` | 2 | agent → C-1 | Completed incident |
| `support.request` | 2 | rescue agent → C-1 | Request medical support at a rescue site |
| `resupply.request` | 2 | agent → C-1 | Request water or medical supplies |
| `resupply.delivered` | 2 | TRUCK-1 → requester | Delivery on scene |
| `resupply.completed` | 1 | TRUCK-1 → C-1 | Delivery report |
| `agent.recovered` | 1 | repaired agent → C-1 | Back online |
| `status` | — | agent → C-1 every 1 s | Heartbeat (fast path, not logged) |

Example readable messages (from `results/logs/baseline-sample.log`):

```
message  ENV   → Emergency Coordinator: New fire reported at Central Plaza (F-1), severity 3
message  C-1   → Firefighter Alpha: Task announcement for F-1: fire at Central Plaza, priority 30
message  FF-3  → Emergency Coordinator: Bid for F-4: utility 12.5, arrival in 4.7 s
message  C-1   → Firefighter Gamma: Assignment decision: F-4 awarded (winning utility 12.5)
support  C-1   Rescue Beta requested medical support at South School; dispatching a medical team (M-3)
```

## 6. Agent decision loop (each 0.1 s step)

```
deliverDue() ─► drain inbox
   │
   ├─ cfp(s): check still notified, not already on the incident, idle, capability, resources
   │      utility = 1.6·priority − 0.22·distance − shortfallPenalty
   │      fire:      refuse if water < 12;  penalty = max(0, need − water) · 0.12
   │      medical:   refuse if supplies < 1; penalty = max(0, need − supplies) · 1.2
   │      bid only the highest-utility CFP; refuse the rest ("committed to higher-utility X")
   │
   ├─ award: validate (alive, idle, no task, incident assigned to me, route exists)
   │      valid → taskId, phase ASSIGNED, plan route, publish award.accepted
   │      invalid → publish refuse invalid_award
   │
   ├─ resupply.delivered → add water/supplies, confirm to TRUCK-1, resume work
   │
   ▼ state machine
 idle ──task?──► en_route ──arrived──► working ──done──► idle
   │               │ blocked road → replan to same target
   │ low water / supplies → hydrant / Medical Store (proactive, no order from coordinator)
   └► refill / restock ─► back to task          waiting_resupply ──timeout 25 s──► self-service
```

## 7. Contract Net workflow

```
ENV: incident.new ─► Coordinator registers incident (status pending)
        │ every tick: pending incidents sorted by priority (severity·10 + min(20, age·0.5))
        ▼
announce(inc): eligible = idle, alive, matching role, not already on the incident
        │ no eligible unit → status pending, retry after 1.0 s ("F-4 waiting: no idle fire unit available")
        ▼
CFPs published to every eligible unit (priority 2, delayed); auction opens with bid window 1.2 s
        ▼
Agents evaluate CFPs; publish proposal for best, refuse for others (conflict counter)
        ▼
after 1.2 s: valid proposals = agent still idle, alive, notified, not already in inc.units
        │ best utility wins (tie → lower id) → award published, unit added to inc.units
        │ no valid proposal → incident returns to pending (or support retried in 1.5 s)
        ▼
Winner accepts only after validation; otherwise refuse invalid_award → coordinator returns it
        ▼
Multi-unit incidents (needUnits 2): while inc.units.length < needUnits the coordinator opens a
support auction (same CFP mechanism, content.support = true) for the remaining seat
        ▼
Work completes when inc.workDone ≥ inc.workRequired with all seats filled or work finished;
incident.status = completed, task.complete → coordinator confirms and updates shared state
```

### Conflict resolution

1. **Task (utility) conflict:** one agent receives CFPs for two incidents announced together. It bids only its highest-utility incident and refuses the other; the refused incident is re-bid or re-announced after the window. Counted and logged as `conflict`.
2. **Bidder conflict:** several units bid for the same incident; only the highest utility is awarded.
3. **Resource conflict:** one refill slot per hydrant; a second firefighter waits (`refill_wait`, `WAITING`) and takes the slot when released. Counted and logged when the slot is granted.
4. **Stale / duplicate award (guardrail):** because bids are not blocked while a proposal is waiting (this was tried and rejected: it slowed response time), one agent can win two simultaneous auctions. The second award reaches a busy agent and is rejected with `refuse invalid_award`; the coordinator logs `Invalid assignment to X rejected (agent already holds a task)` and returns or re-awards the incident. The counter is `invalidAssignments` (about 1.8 per baseline run, more under high load).
5. **Support shortfall:** if no second unit is free for a large incident, the support auction fails gracefully and the existing unit continues; no incident is abandoned.

## 8. Failure detection, recovery and guardrails

| Mechanism | Where | Behaviour |
|---|---|---|
| Crash simulation | `disableAgent()` / `triggerFailure()` / `injectFailure()` | Fault injection at t = 25 s targets an active firefighter (or **Fail agent** button). The agent stops acting and stops heartbeats; state `disabled`, phase `FAILED` |
| Heartbeat detection | `updateCoordinator()` | Missing heartbeat > 3.0 s → `failAgent(agent, 'heartbeat timeout')`, `failure` event, `agent.failed` broadcast |
| Task reassignment | `updateCoordinator()` | The failed agent is removed from `inc.units`; if no unit remains the incident becomes `pending` and is re-announced (logged as `recovery`, `tasksReassigned++`, `taskFailures++`); if another unit still works, a replacement support auction opens |
| Hydrant release | `failAgent()` / `releaseHydrant()` | A failed agent loses its refill slot so others can use it |
| Repair | `repairAgent()` after 15 s (`recoveryPhaseTime` 2 s) | Agent returns to `idle`, `agent.recovered` published, "repaired and back in service", "is back online" |
| Award validation | `onAward()` + coordinator `refuse` handler | Invalid assignments are rejected and returned to the pool |
| Retry limit | `workingBehavior()` | Max 2 action attempts; the second failure abandons the task (`task.failed`) and the coordinator re-announces it |
| Resource limits | `AGENT_LIMITS` | tank 100, supplies 8, truck 65 water / 4 supplies, hydrant reserve 260 (recover 2/s), 1 slot per hydrant |
| Resupply timeout | `waitResupplyBehavior()` | Wait > 25 s → self-service fallback (hydrant or Medical Store) |
| Rerouting | `enRouteBehavior()`, `restockingBehavior()`, `updateSupplyTruck()` | Road block increments `roadVersion`; agents rebuild Dijkstra routes to the same target (`adaptation` event, `replans++`) |
| Resource refusal | `evaluateUtility()` | Firefighter with water < 12 or medical unit with supplies < 1 declines the CFP ("insufficient water" / "insufficient medical supplies") |

## 9. Metrics (computed from recorded events and state)

`Simulation.computeMetrics()` returns:

| Metric | Definition |
|---|---|
| Completion rate | completed incidents / created incidents × 100 |
| Average response time | mean(first assignment time − creation time) over responded incidents |
| Average completion time | mean(completion time − creation time) over completed incidents |
| Response effectiveness | share of created incidents first assigned within 10 s (%) |
| Control messages | messages published excluding periodic `status` heartbeats |
| Average comm delay | mean transmission delay over all non-heartbeat messages (s) |
| Agent utilization | field agents' busy time (en_route, working, refilling, restocking) / (elapsed × number of field agents) × 100; also per agent and per role |
| Failures detected / recoveries / tasks reassigned / failed tasks | counters in `sim.stats`, incremented when the event happens |
| Action failures, conflicts resolved, invalid assignments, replans, escalations, abandoned tasks, no-bid auctions, blocked roads | counters in `sim.stats` |
| Resupply requests/delivered, support requests, water used, supplies used | counters in `sim.stats` |

The UI reads these values directly at run time; the chart uses recorded 2 s snapshots. Each finished run stores configuration, seed, metrics and time in `localStorage` and is compared against historical averages of the same configuration in the History tab and in the Experiments modal.

## 10. Experiment harness

- `runTrial({population, load, fault, seed})` builds a `Simulation`, calls `runHeadless()` (steps until finished or `maxTime` 190 s), returns the metrics record.
- `runExperiment(configKey, {reps, onProgress})` runs the recorded seeds (101, 202, 303, 404, 505) for one `EXPERIMENT_CONFIGS` entry. It is used by the browser **Repeat 5 trials** / **Run 1 trial** buttons.
- `summarize(records)` returns mean, standard deviation, min and max for each metric.
- `scripts/run-experiments.mjs` runs all five configurations × five seeds, writes `results/trials.csv`, `results/summary.csv`, `results/experiment-results.json` and the sample logs `results/logs/<key>-sample.{log,json}`.
- `src/ember/main.js` imports `results/experiment-results.json` at build time and shows the recorded batch (`summary`, 25 runs) next to trials run in EMBER (`src/ember/logic.js` `SCENARIOS`, including `large12`). The modal builds comparison tables and per-trial tables from the stored records; **Run 1 trial** / **Repeat 5 trials** call `runTrial` in the page and store records in `localStorage` (`emberExperimentsV2`); **Open in city** applies the scenario controls.

Configurations and seeds: `baseline` (8, normal), `failure` (8, normal, firefighter index 1 faulty at 25 s), `highload` (8, high 2×), `small6` (6, high 2×), `medium10` (10, high 2×); seeds `[101, 202, 303, 404, 505]`. `configKeyFor(pop, load, fault)` maps a dock selection to a named configuration for history averaging.

## 11. UI and 3D view architecture

- **`src/ember/main.js`** owns the EMBER page state (`sim`, `running`, `speed`, `selection`, `feedTab`, `history`, `expRecords`, `activeExpTab`). DOM panels are only rewritten when their HTML string changes (HTML cache), so rows stay stable while the city animates. Agents are selectable from the city (raycast picking in `EmberScene.pick`) and from the list; incidents from the city or the emergency list. The inspector **Disable agent** / **Repair agent** buttons call `sim.injectFailure(id)` / `sim.repairAgent(a)`; the bottom bar **Fail agent** calls `sim.triggerFailure()`, **Recover** repairs every failed or silent agent, **+ Emergency** calls `sim.spawnIncident()` (and advances 0.6 s while paused so the report reaches the coordinator), **Block road** calls `sim.blockRandomRoad()`, and **Step +1s** advances 1.0 s while paused. **Run 5 trials** / modal trials call `runTrial` and append to `expRecords`.
- **`src/ember/scene.js`** (`EmberScene`) builds the EMBER city once: roads, blocks of lit buildings, trees, street lamps, facility labels at the real engine facility positions, and ambient pedestrians. `ensure`-style maps hold visuals per agent id and incident id. `sync(sim, opts)` updates agent positions and headings from `agent.pos`/`agent.heading`, truck lamps and walking animation, fire-truck crews spraying at fire incidents they work on, incident markers (flames for fire; pulsing beacons for collapse and casualty), blocked-road barriers from `sim.blocked`/`sim.edges`, the supply truck, the selection ring, beams and speech bubbles, then renders. `onMessage(sim, m, now)` draws a cyan beam from sender to receiver and a short human-readable speech bubble. Agents and incidents carry `userData.pick` for raycast selection.
- **Camera:** orbit drag and wheel zoom are handled in `EmberScene.bindInput`; **Follow truck** cycles through active firefighter trucks and the overview; **Reset view** restores the default angle.
- **Exports:** **Export** downloads `ember-trace.json` (config, metrics, log, messages, incidents, history, experiments) and `ember-history.csv`.

## 12. Optional living-city simulation layer

`src/sim/livingCity.js` contains a miniature city layer written in pure JavaScript (no DOM, no Three.js). `src/sim/engine.js` imports `CityLife` and attaches it only when a simulation is created with `{ city: true }`. The EMBER interface, `src/sim/experiments.js` and `scripts/run-experiments.mjs` do not pass that flag, so the interface, the rendering and all recorded experiments stay exactly as described in sections 1–11. The layer is verified headlessly in `tests/city.test.mjs`.

**State separation.** The emergency `sim` object remains the single source of truth. `sim.city` reads `sim.incidents`, `sim.t`, `sim.blocked` and agent positions. It stores its own messages in `sim.city.messages` and logs them with `sim.logEvent('city' | 'alert', ...)`. It never calls `sim.publish()`, so the emergency broker, `controlMessages` and `messagesTotal` do not change when the layer is on.

### 12.1 Layout (`buildCityLayout(2026)`)

- 5 districts by nearest district centre: Residential, Commercial, Industrial, Civic, Transport. The city is 1500 m wide (15 m per world unit).
- 60 buildings on a 4 × 4 lot grid in four quadrants, each with type, district, size, height, fire risk and name. Four park slots become parks.
- 4 parks plus 2 edge staging areas = 6 evacuation points (`EV-1` … `EV-6`).
- 9 intersections from the engine road graph `NODES`, with roads from `EDGES`.
- The 8 engine emergency sites (`SITES`) attach to the nearest buildings.
- The layout is deterministic: the default seed always builds the same city.

### 12.2 Citizens

`CityLife` creates 120 citizens (`C-001` …). Each has a persistent ID, name, look, personality, home, workplace, daily schedule, relationships, awareness radius, walking speed, emotions (`fear`, `calm`), memory, decision log and current activity.

| Personality | Speed × | Awareness | Evacuation rule | Behaviour |
|---|---|---|---|---|
| Cautious | 0.92 | 24 | early | Avoids risky streets, leaves the hazard area early |
| Social | 1.00 | 14 | after alert | Starts conversations more often, shares news |
| Curious | 1.05 | 20 | late | Watches the incident from a safe viewpoint |
| Helpful | 0.98 | 18 | guide | Alerts neighbours, guides people to an evacuation point |
| Anxious | 1.12 | 26 | first | Moves to safety as soon as danger appears |
| Routine-driven | 0.96 | 10 | on warning | Keeps the schedule until a warning or close danger |

Each citizen cycles through `work → errand → leisure → home` with seeded durations. A citizen walks on sidewalks, or walks to its car, drives, parks and walks the last part. Conversations between nearby citizens use the topic `greeting`, `alert` or `incident`, based on the nearest hazard. Each line is a real `conversation` city message.

When a citizen is within its awareness radius of an active incident, it reacts by personality: alerting neighbours, helping people to an evacuation point, watching from a viewpoint, avoiding the area, evacuating on foot or by car, sheltering in a safe building, or keeping the schedule. Fear rises near a hazard and falls after the citizen reaches safety. When no hazard threatens the citizen, it returns home and resumes its schedule. A citizen inside or next to an incident can become trapped (`seeking_help`, at most two per incident), sends a critical `request` to `C-1`, and is freed by a rescue or medical unit on scene.

### 12.3 Civilian traffic

24 civilian cars (`CAR-01` …) drive only on the engine road graph. Routes come from `buildRoadPath()` with Dijkstra over `NODES` / `EDGES`. Cars keep to the right lane, move along waypoints at their current speed (no jumping), wait at red signals (6 s east–west green, then 6 s north–south green), yield to moving emergency vehicles within 5.5 units and to pedestrians ahead, stop behind the car in front, rebuild the route when a road edge is in `sim.blocked`, and creep forward after 2.5 s to clear a jam.

### 12.4 City messages

City messages are separate from the emergency broker:

```
{ id, t, from, to, type, priority, incidentId, text, delay, deliverAt, status, ackAt, ackBy, city: true }
```

| Type | Priority | Sender → Receiver | Purpose |
|---|---|---|---|
| `conversation` | normal / high | citizen ↔ citizen | Dialogue line from a conversation topic |
| `alert` | critical / high | citizen → `C-1` or citizen → citizen | Smoke report or neighbour warning |
| `request` | critical | citizen → `C-1` | Trapped or injured citizen asks for help |
| `warning` | critical / high | `C-1` → `citizens` | Coordinator warning with incident, site and evacuation advice |
| `response` | same as cause | `C-1` → citizen | Help is on the way, or report received |
| `status` | high | rescue / medical unit → `C-1` | A trapped citizen was located and evacuated |

Messages move from `sending` to `delivered` at `deliverAt`. `alert`, `request` and `warning` also record an acknowledgement (`ackAt`, `ackBy`) about 0.5 s later. All text is a template sentence built from live simulation state.

### 12.5 Tests

`tests/city.test.mjs` has 8 tests: deterministic layout and target scale; optional layer and unchanged emergency metrics; citizen identities, appearances, homes, jobs and relationships; schedules, walking paths and conversations; civilian traffic on roads without teleport; structured city messages with delivery and acknowledgement, separate from emergency messaging; personality effects on emergency decisions; and responsiveness with 120 citizens, 24 cars and 8 agents.
