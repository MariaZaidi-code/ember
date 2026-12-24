// Configuration for the MAS design:
// Scenario: Urban Fire Emergency (multiple fires, structural collapses and casualties)
// Communication: publish-subscribe message bus with structured, delayed messages
// Coordination: centralized Contract Net (CFP -> proposal -> award) with priority-based conflict resolution

export const NODES = {
  n0: { x: 10, z: 10 },
  n1: { x: 50, z: 10 },
  n2: { x: 90, z: 10 },
  n3: { x: 10, z: 50 },
  n4: { x: 50, z: 50 },
  n5: { x: 90, z: 50 },
  n6: { x: 10, z: 90 },
  n7: { x: 50, z: 90 },
  n8: { x: 90, z: 90 },
};

export const EDGES = [
  ['n0', 'n1'], ['n1', 'n2'],
  ['n3', 'n4'], ['n4', 'n5'],
  ['n6', 'n7'], ['n7', 'n8'],
  ['n0', 'n3'], ['n3', 'n6'],
  ['n1', 'n4'], ['n4', 'n7'],
  ['n2', 'n5'], ['n5', 'n8'],
];

export const ROAD_NAMES = [
  'North Ave', 'East Blvd', 'Central St', 'South Rd',
  'West St', 'Harbor Rd', 'Park Ln', 'Ring Rd',
  'Market St', 'Station Rd', 'Riverside Dr', 'Dock Rd',
];

export const SITES = [
  { id: 'S1', name: 'North Market', node: 'n1', x: 50, z: 17, type: 'fire', kind: 'commercial' },
  { id: 'S2', name: 'East Tower', node: 'n2', x: 84, z: 15, type: 'rescue', kind: 'commercial' },
  { id: 'S3', name: 'West Clinic', node: 'n3', x: 17, z: 50, type: 'medical', kind: 'hospital' },
  { id: 'S4', name: 'Central Plaza', node: 'n4', x: 41, z: 41, type: 'fire', kind: 'residential' },
  { id: 'S5', name: 'Riverside Mall', node: 'n5', x: 86, z: 57, type: 'fire', kind: 'commercial' },
  { id: 'S6', name: 'South School', node: 'n7', x: 50, z: 80, type: 'rescue', kind: 'residential' },
  { id: 'S7', name: 'Southwest Houses', node: 'n6', x: 16, z: 85, type: 'fire', kind: 'residential' },
  { id: 'S8', name: 'Southeast Offices', node: 'n8', x: 82, z: 85, type: 'medical', kind: 'commercial' },
];

export const FACILITIES = [
  { id: 'COMMAND', name: 'Emergency HQ', x: 10, z: 50, kind: 'command' },
  { id: 'HYD1', name: 'Hydrant West', x: 12, z: 92, kind: 'hydrant' },
  { id: 'HYD2', name: 'Hydrant East', x: 88, z: 8, kind: 'hydrant' },
  { id: 'LOGISTICS', name: 'Supply Depot', x: 57, z: 43, kind: 'depot' },
  { id: 'MEDDEPOT', name: 'Medical Store', x: 92, z: 82, kind: 'meddepot' },
  { id: 'FIRESTATION', name: 'Fire Station', x: 57, z: 51, kind: 'station' },
];

export function facility(id) {
  return FACILITIES.find((f) => f.id === id);
}

const GREEK = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'];

export const ROLE_SPECS = {
  coordinator: { label: 'Emergency Coordinator', color: '#ffd166', speed: 0, capability: null, prefix: 'C', vehicle: null },
  firefighter: { label: 'Firefighter', color: '#ff5a36', speed: 16, capability: 'fire', prefix: 'FF', vehicle: 'fire' },
  rescue: { label: 'Rescue', color: '#4cc9f0', speed: 14, capability: 'rescue', prefix: 'R', vehicle: 'rescue' },
  medical: { label: 'Medical', color: '#52b788', speed: 18, capability: 'medical', prefix: 'M', vehicle: 'ambulance' },
};

// Human name for each agent, e.g. "Firefighter Alpha", "Medical Beta".
export function agentName(role, index, id) {
  if (role === 'coordinator') return 'Emergency Coordinator';
  return `${ROLE_SPECS[role].label} ${GREEK[index] ?? `#${index + 1}`}`;
}

// Display phases used in the UI (spec states): IDLE, OBSERVING, PLANNING, NEGOTIATING,
// ASSIGNED, MOVING, EXECUTING, WAITING, FAILED, RECOVERING, COMPLETED.
export const PHASE_LABEL = {
  IDLE: 'Idle', OBSERVING: 'Observing', PLANNING: 'Planning', NEGOTIATING: 'Negotiating',
  ASSIGNED: 'Assigned', MOVING: 'Moving', EXECUTING: 'Executing', WAITING: 'Waiting',
  FAILED: 'Failed', RECOVERING: 'Recovering', COMPLETED: 'Completed',
};

export const INCIDENT_SPECS = {
  fire: {
    label: 'Fire', role: 'firefighter', capability: 'fire', baseWork: 35, workPerSeverity: 25, workRate: 12,
    resource: 'water', resourcePerWork: 0.45, prefix: 'F',
  },
  rescue: {
    label: 'Collapse / Trapped', role: 'rescue', capability: 'rescue', baseWork: 28, workPerSeverity: 18, workRate: 9,
    resource: null, resourcePerWork: 0, prefix: 'R',
  },
  medical: {
    label: 'Casualty', role: 'medical', capability: 'medical', baseWork: 12, workPerSeverity: 10, workRate: 8,
    resource: 'supplies', resourcePerWork: 0.08, prefix: 'M',
  },
};

// Larger incidents need several units working together (multi-agent collaboration).
export function unitsRequired(type, severity) {
  if (type === 'medical') return 1;
  return severity >= 3 ? 2 : 1;
}

export const AGENT_LIMITS = {
  waterMax: 100,
  suppliesMax: 8,
  refillRate: 25,
  medicalRestock: 6,
  supplyWater: 65,
  supplySupplies: 4,
  supplyTruckSpeed: 15,
  bidWindow: 1.2,
  heartbeatInterval: 1.0,
  heartbeatTimeout: 3.0,
  repairDelay: 15,
  recoveryPhaseTime: 2.0,
  maxActionAttempts: 2,
  resupplyWaitTimeout: 25,
  lowWaterThreshold: 35,
  lowSuppliesThreshold: 2,
  hydrantSlots: 1,
  hydrantReserve: 260,
  hydrantRecover: 2,
};

export function workRequired(type, severity) {
  const s = INCIDENT_SPECS[type];
  return s.baseWork + s.workPerSeverity * severity;
}

export function resourceRequired(type, work) {
  const s = INCIDENT_SPECS[type];
  return s.resource ? Math.ceil(work * s.resourcePerWork) : 0;
}

// Rapidity of emergency generation per workload setting.
export const LOAD_SPECS = {
  normal: { label: 'Normal', multiplier: 1, meanInterval: 5.5 },
  high: { label: 'High 2x', multiplier: 2, meanInterval: 3.0 },
  extreme: { label: 'Extreme 3x', multiplier: 3, meanInterval: 2.0 },
};

export function agentDefs(population) {
  if (population <= 6) return [['coordinator', 1], ['firefighter', 2], ['rescue', 1], ['medical', 2]];
  if (population <= 8) return [['coordinator', 1], ['firefighter', 3], ['rescue', 2], ['medical', 2]];
  if (population <= 10) return [['coordinator', 1], ['firefighter', 4], ['rescue', 3], ['medical', 2]];
  return [['coordinator', 1], ['firefighter', 5], ['rescue', 4], ['medical', 2]];
}

export const SEEDS = [101, 202, 303, 404, 505];

export const EXPERIMENT_CONFIGS = {
  baseline: {
    key: 'baseline',
    label: 'Normal operation | 8 agents, normal workload',
    experiment: 1,
    population: 8, load: 'normal', fault: null,
    seeds: SEEDS,
  },
  failure: {
    key: 'failure',
    label: 'Failure and recovery | 8 agents, active firefighter disabled at t = 25 s',
    experiment: 2,
    population: 8, load: 'normal', fault: { role: 'firefighter', index: 1, at: 25 },
    seeds: SEEDS,
  },
  highload: {
    key: 'highload',
    label: 'High workload | 8 agents, 2x emergencies',
    experiment: 3,
    population: 8, load: 'high', fault: null,
    seeds: SEEDS,
  },
  small6: {
    key: 'small6',
    label: 'Small team | 6 agents, 2x emergencies',
    experiment: 3,
    population: 6, load: 'high', fault: null,
    seeds: SEEDS,
  },
  medium10: {
    key: 'medium10',
    label: 'Scaled team | 10 agents, 2x emergencies',
    experiment: 3,
    population: 10, load: 'high', fault: null,
    seeds: SEEDS,
  },
};

export function configKeyFor(pop, load, fault) {
  for (const [key, cfg] of Object.entries(EXPERIMENT_CONFIGS)) {
    if (cfg.population === pop && cfg.load === load && Boolean(cfg.fault) === Boolean(fault)) return key;
  }
  return 'custom';
}
