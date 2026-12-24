// Configuration for the chosen MAS design:
// Scenario: Urban Fire Emergency (multiple fires, collapses and casualties)
// Communication: publish-subscribe message bus with structured messages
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
  { id: 'S1', name: 'North Market', node: 'n1', x: 50, z: 17, type: 'fire' },
  { id: 'S2', name: 'East Tower', node: 'n2', x: 84, z: 15, type: 'rescue' },
  { id: 'S3', name: 'West Clinic', node: 'n3', x: 17, z: 50, type: 'medical' },
  { id: 'S4', name: 'Central Plaza', node: 'n4', x: 41, z: 41, type: 'fire' },
  { id: 'S5', name: 'Riverside Mall', node: 'n5', x: 86, z: 57, type: 'fire' },
  { id: 'S6', name: 'South School', node: 'n7', x: 50, z: 80, type: 'rescue' },
  { id: 'S7', name: 'Southwest Houses', node: 'n6', x: 16, z: 85, type: 'fire' },
  { id: 'S8', name: 'Southeast Offices', node: 'n8', x: 82, z: 85, type: 'medical' },
];

export const FACILITIES = [
  { id: 'COMMAND', name: 'Command Center', x: 10, z: 50, kind: 'command' },
  { id: 'HYD1', name: 'Hydrant West', x: 12, z: 92, kind: 'hydrant' },
  { id: 'HYD2', name: 'Hydrant East', x: 88, z: 8, kind: 'hydrant' },
  { id: 'LOGISTICS', name: 'Supply Depot', x: 57, z: 43, kind: 'depot' },
  { id: 'MEDDEPOT', name: 'Medical Store', x: 92, z: 82, kind: 'meddepot' },
];

export function facility(id) {
  return FACILITIES.find((f) => f.id === id);
}

export const ROLE_SPECS = {
  coordinator: { label: 'Coordinator', color: '#ffd166', speed: 0, capability: null, prefix: 'C' },
  firefighter: { label: 'Firefighter', color: '#ff5a36', speed: 16, capability: 'fire', prefix: 'FF' },
  rescue: { label: 'Rescue', color: '#4cc9f0', speed: 14, capability: 'rescue', prefix: 'R' },
  medical: { label: 'Medical', color: '#52b788', speed: 18, capability: 'medical', prefix: 'M' },
  logistics: { label: 'Logistics', color: '#b388ff', speed: 13, capability: 'resupply', prefix: 'L' },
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

export const AGENT_LIMITS = {
  waterMax: 100,
  suppliesMax: 8,
  refillRate: 25,
  medicalRestock: 6,
  logisticsWater: 70,
  logisticsSupplies: 4,
  bidWindow: 1.0,
  heartbeatInterval: 1.0,
  heartbeatTimeout: 3.0,
  repairDelay: 15,
  maxActionAttempts: 2,
  resupplyWaitTimeout: 25,
  lowWaterThreshold: 35,
  lowSuppliesThreshold: 2,
  hydrantSlots: 1,
};

export function workRequired(type, severity) {
  const s = INCIDENT_SPECS[type];
  return s.baseWork + s.workPerSeverity * severity;
}

export function resourceRequired(type, work) {
  const s = INCIDENT_SPECS[type];
  return s.resource ? Math.ceil(work * s.resourcePerWork) : 0;
}

export function agentDefs(population) {
  if (population >= 12) {
    return [
      ['coordinator', 1], ['firefighter', 5], ['rescue', 3], ['medical', 2], ['logistics', 1],
    ];
  }
  return [
    ['coordinator', 1], ['firefighter', 3], ['rescue', 2], ['medical', 1], ['logistics', 1],
  ];
}

export const EXPERIMENT_CONFIGS = {
  baseline: {
    key: 'baseline',
    label: 'Normal operation (8 agents, normal load)',
    population: 8, load: 'normal', fault: null,
    seeds: [101, 202, 303, 404, 505],
  },
  failure: {
    key: 'failure',
    label: 'Agent failure & recovery (8 agents, active FF disabled at t=25s)',
    population: 8, load: 'normal', fault: { role: 'firefighter', index: 1, at: 25 },
    seeds: [101, 202, 303, 404, 505],
  },
  highload: {
    key: 'highload',
    label: 'High workload (8 agents, 2x emergencies)',
    population: 8, load: 'high', fault: null,
    seeds: [101, 202, 303, 404, 505],
  },
  scaled: {
    key: 'scaled',
    label: 'Scaled population (12 agents, 2x emergencies)',
    population: 12, load: 'high', fault: null,
    seeds: [101, 202, 303, 404, 505],
  },
};
