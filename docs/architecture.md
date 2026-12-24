# Agent Architecture, Communication and Coordination Workflow

## 1. System layers

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                            Browser (src/main.js)                             │
│  Controls · Dashboard · Progress chart · History (localStorage) · Event log  │
└───────────────┬──────────────────────────────────────────────┬───────────────┘
                │ reads state / calls step()                    │ renders snapshot
┌───────────────▼──────────────────────────────┐  ┌────────────▼──────────────┐
│      Simulation engine (src/sim/engine.js)   │  │  Three.js view (scene.js) │
│  Environment · Agents · MessageBus · Auctions│  │  map, roads, hazards,     │
│  Metrics from recorded events (pure JS)      │  │  agents, labels, picking  │
└───────────────┬──────────────────────────────┘  └───────────────────────────┘
                │ same engine imported headlessly
        ┌───────▼────────┐   ┌──────────────────────┐
        │ experiments.js │   │ scripts/run-experiments.mjs │ -> results/
        └────────────────┘   └──────────────────────┘
```

The engine is deterministic per seed, has no DOM dependency, and is the single source of truth. The 3D view only visualises state; it never decides.

## 2. Agent architecture

```
                    ┌───────────────────────────────┐
                    │        Coordinator C-1        │
                    │  beliefs: incidents, auctions,│
                    │  heartbeats, resupply queue   │
                    │  goals: resolve all incidents,│
                    │  keep units alive             │
                    └───▲───────────┬───────────────┘
        proposal / refuse / status │ CFP / award / agent.failed
        task.complete / task.failed│
        resupply.request           │
┌─────────────────────────────────┴───────────────────────────────────────────┐
│                    Publish–Subscribe Message Bus (inboxes)                  │
└───▲──────────────┬───────────────────▲──────────────┬───────────────────▲───┘
    │ cfp / award  │ resupply.delivered│ cfp / award  │ resupply.request  │
┌───┴───────────┐ ┌┴───────────────┐ ┌─┴────────────┐ ┌┴─────────────────┐ │
│ Firefighter FF│ │ Rescue R       │ │ Medical M    │ │ Logistics L      │ │
│ water 0–100   │ │ capability:    │ │ supplies 0–8 │ │ cargo, req queue │ │
│ extinguish    │ │ rescue, clear  │ │ treat        │ │ move resources   │ │
└───────────────┘ └────────────────┘ └──────────────┘ └──────────────────┘     │
                                  Environment (ENV) ──────────────────────────┘
                         incident.new · road.blocked · fault injection · escalation
```

Each field agent has **private state**: position, state, task id, attempt counter, water/supplies, failed/silent flags, last heartbeat time, path, util time, last decision, target. **Shared state** is held by the coordinator: incident table, open auctions, resupply queue, hydrant locks, road blocks.

### Agent roles, goals and capabilities

| Role | Count (8 / 12) | Goal | Capability | Key states |
|---|---|---|---|---|
| Coordinator | 1 / 1 | Resolve all emergencies fairly and quickly | — | `coordinating` |
| Firefighter | 3 / 5 | Extinguish fire incidents | `fire`, uses water | idle, en_route, working, refilling, refill_wait, waiting_resupply |
| Rescue | 2 / 3 | Clear collapses / free trapped people | `rescue` | idle, en_route, working |
| Medical | 1 / 2 | Treat casualties | `medical`, uses supplies | idle, en_route, working, restocking, waiting_resupply |
| Logistics | 1 / 1 | Deliver water/supplies between depot and units | `resupply` | idle, restocking, en_route (resupply) |

## 3. Agent decision loop (each 0.1 s step)

```
receive inbox ─► interpret (cfp / award / resupply.delivered)
      │
      ├─ cfp(s): evaluate utility of each incident
      │      utility = 1.6·priority − 0.22·distance − resourceShortfallPenalty
      │      bid the highest utility; REFUSE the others ("committed to higher-utility X")
      │
      ├─ award: validate (alive, idle, no task, capability, route exists)
      │      valid → accept, plan route, state = en_route
      │      invalid → REFUSE invalid_award (coordinator returns task to pool)
      │
      ▼
state machine:
 idle ──task? ─► en_route ──arrived──► working ──done──► idle
   │               │ road blocked → replan (same target)     │ low water / supplies
   │ low water/supplies → hydrant / medical store            ▼
   └► restocking ─► refill ─► back to task          waiting_resupply ─► working
                                                     (timeout 25 s → self-service fallback)
```

Working progress: `work_done += workRate·dt`, resource use = `resourcePerWork·progress`. Action failure chance per step (seeded RNG) causes a 15 % progress setback; after `maxActionAttempts = 2` failures the agent abandons the task (`task.failed`), and the coordinator re-announces it.

## 4. Communication mechanism (publish–subscribe)

All messages are structured records: `{ id, t, from, to, type, content }`. `to` is an agent id, `role:<role>`, `all`, or `C-1`. The bus copies each message to the inboxes of all subscribers of the destination; agents process their inbox once per tick. All non-heartbeat messages are logged with timestamps.

| Type | Sender → Receiver | Purpose |
|---|---|---|
| `incident.new` | ENV → C-1 | New emergency with id, type, site, severity, priority |
| `road.blocked` | ENV → all | Environmental change; triggers replanning |
| `cfp` | C-1 → idle matching agents | Call for proposals (incident summary, priority, work remaining, position) |
| `proposal` | agent → C-1 | Bid: incident id, utility, ETA |
| `refuse` | agent → C-1 | Declined bid or rejected invalid award |
| `award` | C-1 → winning agent | Assignment with winning utility |
| `award.accepted` | agent → C-1 | Confirmation |
| `status` | agent → C-1 (heartbeat, each 1 s) | Liveness + private state summary (excluded from control message count) |
| `task.complete` / `task.failed` | agent → C-1 | Outcome report |
| `resupply.request` | agent → C-1 | Request water or medical supplies |
| `resupply.delivered` | L-1 → requester | Delivery with reqId, resource, amount |
| `resupply.completed` | L-1 → C-1 | Delivery report |
| `agent.failed` | C-1 → all | Failure broadcast |
| `agent.recovered` | agent → C-1 | Back online after repair |

## 5. Coordination workflow (Contract Net + priority)

```
ENV: incident.new ─► Coordinator registers incident (status = pending)
        │
        ▼  every tick, pending incidents sorted by priority = severity·10 + min(20, age·0.5)
Coordinator: announce(CFP) to all idle units with the needed capability
        │  incident.status = bidding; auction opens (bid window = 1.0 s)
        ▼
Field agents: evaluate all CFPs received in the same tick
        │  highest utility → PROPOSAL
        │  other CFPs → REFUSE (task-level conflict resolved locally by utility)
        ▼
Coordinator: after 1.0 s window
        │  valid proposals = agent still idle & alive
        │  best utility wins (tie → lower id) → AWARD; incident.status = assigned
        │  no valid proposal → status = pending, retry after 1 s
        ▼
Winner accepts only if validation passes (idle, alive, capability, route).
If not → REFUSE invalid_award; coordinator resets task to pending (guardrail count++)
        │
        ▼
Agent works; on completion → incident.status = completed; TASK_COMPLETE
On failure/abandon → TASK_FAILED → incident pending → next CFP round
```

### Conflict resolution

1. **Task conflict (utility):** when two emergencies are announced together, the same agent receives both CFPs in one tick. It bids only on its highest-utility incident and refuses the other. The refused incident is re-awarded to the next-best bidder or re-announced after the bid window.
2. **Bidder conflict (auction):** several units bid for the same incident; the coordinator awards the highest utility only.
3. **Resource conflict (hydrant):** each hydrant has one refill slot. A second firefighter that arrives waits (`refill_wait`); when the slot is released, the waiting agent acquires it, the conflict is counted and logged.
4. **Stale assignment (guardrail):** an award to an agent that is no longer idle is rejected and the task returns to the pool.

## 6. Failure detection, recovery and guardrails

| Mechanism | Where | Behaviour |
|---|---|---|
| Crash simulation | `disableAgent()` (fault injection @25 s or UI button) | Agent stops acting and stops heartbeats; state `disabled` |
| Heartbeat detection | `updateCoordinator()` | Missing heartbeat > 3 s → `failAgent()` (`failure` event, broadcast) |
| Task reassignment | `updateCoordinator()` | Unfinished task → `pending`, relogged as `recovery`, re-announced via CFP to remaining idle units |
| Repair | `repairAgent()` after 15 s | Agent returns to `idle`, `agent.recovered` published |
| Award validation | `onAward()` + coordinator `invalid_award` | Invalid assignments are rejected and returned to the pool |
| Retry limit | `workingBehavior()` | Max 2 action attempts per agent-task; then abandon & report |
| Resource limits | `AGENT_LIMITS` | Water tank 100, supplies 8, logistics trip cap 70 water / 4 supplies, 1 refill slot per hydrant |
| Resupply timeout | `waitResupplyBehavior()` | Wait > 25 s → fall back to hydrant / medical store |
| Rerouting | `enRouteBehavior()`, `restockingBehavior()` | Road block increments `roadVersion`; agents rebuild Dijkstra path to the same target |

## 7. Metrics computed from recorded events

| Metric | Definition |
|---|---|
| Completion rate | completed incidents / created incidents × 100 |
| Average response time | mean(first assignment time − creation time) over responded incidents |
| Average completion time | mean(completion time − creation time) over completed incidents |
| Control messages | messages published excluding periodic `status` heartbeats (total including heartbeats also shown) |
| Agent utilization | field agents' time in `en_route`, `working`, `refilling`, `restocking`, `delivering` / (elapsed time × number of field agents) × 100 |
| Failures / reassignments / conflicts / reroutes / escalations / resupplies | counters incremented in the engine at the moment the event happens |

The dashboard reads these directly from the engine at run time; the chart uses recorded 2 s snapshots. Finished runs are stored with configuration, seed, outcome, failures and timestamp, and compared with historical averages of the same configuration in the UI.
