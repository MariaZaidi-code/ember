// Living city subsystem for EMBER (pure simulation logic, no DOM / Three.js).
// Citizens have persistent identities, personalities, schedules, relationships,
// emotions, memory and emergency reactions. Civilian vehicles follow the road
// network. City messages are structured and separate from the emergency control
// message budget so recorded headless experiments stay unchanged.
import { RNG } from './rng.js';
import { NODES, EDGES, SITES, FACILITIES } from './config.js';

export const CITY_WIDTH_METERS = 1500;
export const METERS_PER_UNIT = 15;

export const DISTRICTS = [
  { id: 'residential', name: 'Residential', color: '#4f8a5b', center: { x: 24, z: 82 } },
  { id: 'commercial', name: 'Commercial', color: '#c98a3a', center: { x: 76, z: 24 } },
  { id: 'industrial', name: 'Industrial', color: '#8a6f5a', center: { x: 22, z: 24 } },
  { id: 'civic', name: 'Civic', color: '#4a78a8', center: { x: 24, z: 52 } },
  { id: 'transport', name: 'Transport', color: '#7a6ea8', center: { x: 76, z: 82 } },
];

export const PERSONALITIES = {
  cautious: {
    label: 'Cautious', color: '#5ce1ed', speed: 0.92, awareness: 24, evacuation: 'early',
    description: 'Avoids risky streets and evacuates early. Prefers safe routes away from hazards.',
  },
  social: {
    label: 'Social', color: '#ffc36b', speed: 1.0, awareness: 14, evacuation: 'after alert',
    description: 'Talks to nearby people, forms groups and shares news about incidents.',
  },
  curious: {
    label: 'Curious', color: '#b388ff', speed: 1.05, awareness: 20, evacuation: 'late',
    description: 'Investigates unusual events from a safe distance before moving away.',
  },
  helpful: {
    label: 'Helpful', color: '#60dda4', speed: 0.98, awareness: 18, evacuation: 'guide',
    description: 'Alerts others, reports incidents and helps people when it is safe.',
  },
  anxious: {
    label: 'Anxious', color: '#ff8d7c', speed: 1.12, awareness: 26, evacuation: 'first',
    description: 'Seeks safety quickly when alarms or smoke appear.',
  },
  routine: {
    label: 'Routine-driven', color: '#9bb0c3', speed: 0.96, awareness: 10, evacuation: 'on warning',
    description: 'Follows a predictable daily schedule until an emergency warning interrupts it.',
  },
};
export const PERSONALITY_KEYS = Object.keys(PERSONALITIES);

const FIRST_NAMES = [
  'Ayesha', 'Bilal', 'Sana', 'Hamza', 'Zara', 'Usman', 'Mahnoor', 'Ali', 'Fatima', 'Omar',
  'Hira', 'Saad', 'Noor', 'Danish', 'Iqra', 'Tariq', 'Rabia', 'Faisal', 'Mehak', 'Junaid',
  'Sadia', 'Kamran', 'Nida', 'Asad', 'Areeba', 'Imran', 'Laiba', 'Talha', 'Rimsha', 'Faizan',
  'Aleena', 'Shayan', 'Maryam', 'Hassan', 'Anum', 'Zain', 'Sidra', 'Rehan', 'Komal', 'Waleed',
];
const LAST_NAMES = ['Ahmed', 'Khan', 'Malik', 'Raza', 'Hussain', 'Sheikh', 'Qureshi', 'Iqbal', 'Siddiqui', 'Butt'];

const BUILDING_NAMES = {
  residential: ['Maple Residences', 'Cedar Homes', 'Rose Apartments', 'Family Court', 'Gulberg Villas', 'Parkview Flats', 'School Lane House', 'Orchard Homes', 'Riverside Cottages', 'Hillcrest Apartments', 'Neighborhood School', 'Greenfield Homes'],
  commercial: ['North Market', 'City Bazaar', 'Grand Plaza', 'Market Corner', 'Riverside Mall', 'Tech Offices', 'Blue Tower', 'Metro Shops', 'Spice Restaurant', 'Harbor Offices', 'Central Mall', 'East Side Cafe'],
  industrial: ['Iron Works', 'Harbor Warehouse', 'Textile Mill', 'Steel Yard', 'Cold Storage', 'Dock Workshop', 'Brick Factory', 'Power Depot', 'Cargo Shed', 'Foundry No. 2', 'Paint Works', 'Grain Store'],
  civic: ['Emergency HQ', 'City Hospital', 'West Clinic', 'Fire Station', 'Police Station', 'Civic Hall', 'Public Library', 'District Court', 'Community Centre', 'Civic Offices', 'Town Hall', 'Emergency Annex'],
  transport: ['Central Bus Station', 'Depot Parking', 'Station Offices', 'East Bus Stop', 'Harbor Terminal', 'South Parking', 'Rail Yard', 'Cargo Office', 'Taxi Stand', 'Transit Hub', 'Parking Deck', 'Marshalling Yard'],
};
const BUILDING_TYPES = {
  residential: ['home', 'home', 'apartment', 'school'],
  commercial: ['shop', 'shop', 'restaurant', 'office', 'mall'],
  industrial: ['factory', 'warehouse', 'depot'],
  civic: ['hospital', 'hq', 'police', 'firestation', 'clinic', 'government'],
  transport: ['busstation', 'parking', 'office', 'warehouse', 'parking'],
};
export const BUILDING_TYPE_LABELS = {
  home: 'Home', apartment: 'Apartments', school: 'School', shop: 'Shop', restaurant: 'Restaurant', office: 'Offices',
  mall: 'Mall', factory: 'Factory', warehouse: 'Warehouse', depot: 'Depot', hospital: 'Hospital', hq: 'Emergency HQ',
  police: 'Police Station', firestation: 'Fire Station', clinic: 'Clinic', government: 'Government Building',
  busstation: 'Bus Station', parking: 'Parking Area',
};

const CAR_COLORS = [0x3d6ea8, 0x8a4f9e, 0xd9a441, 0x4f8a5b, 0xddd6c8, 0xc94f4f, 0x4a7a8c, 0x6b6b8a];
const SHIRTS = [0x3d6ea8, 0x8a4f9e, 0xd9a441, 0x4f8a5b, 0xddd6c8, 0xc96a5a, 0x5a8fa8, 0xa86a8a, 0x6a8a4f];
const PANTS = [0x26303c, 0x3a3f4a, 0x4a3b2c, 0x2f3a45];
const SKINS = [0xe3b995, 0xd6a27a, 0xc58c62, 0xf0c9a4];
const HATS = [0xd33, 0xf2c230, 0x2f6fed, 0x333333, 0x2f8f6a, null];

function districtOf(x, z) {
  let best = DISTRICTS[0], bestD = Infinity;
  for (const d of DISTRICTS) {
    const dist = Math.hypot(d.center.x - x, d.center.z - z);
    if (dist < bestD) { bestD = dist; best = d; }
  }
  return best.id;
}

// Deterministic city layout: 5 districts, 60 buildings, 4 parks, evacuation zones.
export function buildCityLayout(layoutSeed = 2026) {
  const rng = new RNG(layoutSeed);
  const buildings = [];
  const parks = [];
  const nameCounters = Object.fromEntries(Object.keys(BUILDING_NAMES).map((k) => [k, 0]));

  // 4 large city quadrants around the main roads (x,z = 10, 50, 90), 4x4 lots each = 64 slots.
  const quadrants = [
    [14, 46, 14, 46], [54, 86, 14, 46], [14, 46, 54, 86], [54, 86, 54, 86],
  ];
  let slotIndex = 0;
  const parkSlots = new Set(['2-1', '3-1']); // reserved for parks
  for (let q = 0; q < quadrants.length; q++) {
    const [x0, x1, z0, z1] = quadrants[q];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const key = `${i}-${j}`;
      const cx = x0 + ((i + 0.5) / 4) * (x1 - x0);
      const cz = z0 + ((j + 0.5) / 4) * (z1 - z0);
      if (parks.length < 4 && parkSlots.has(key)) {
        parks.push({ id: `P-${parks.length + 1}`, name: ['Central Park', 'South Green', 'East Garden', 'Market Park'][parks.length], x: cx, z: cz, r: 3.6 });
        continue;
      }
      const district = districtOf(cx, cz);
      const types = BUILDING_TYPES[district];
      const type = rng.pick(types);
      const names = BUILDING_NAMES[district];
      const nameIdx = nameCounters[district]++ % names.length;
      const h = type === 'office' || type === 'apartment' || type === 'hospital' ? rng.range(6.5, 9.5) : type === 'factory' || type === 'mall' || type === 'hq' ? rng.range(4.5, 7) : rng.range(2.6, 4.2);
      buildings.push({
        id: `B-${String(buildings.length + 1).padStart(2, '0')}`, name: names[nameIdx], type,
        district, x: Math.round(cx * 10) / 10, z: Math.round(cz * 10) / 10,
        w: rng.range(4.4, 5.6), d: rng.range(4.4, 5.6), h: Math.round(h * 10) / 10,
        fireRisk: district === 'industrial' ? 'high' : district === 'commercial' ? 'medium' : 'low',
        siteId: null, homes: [], jobs: [],
      });
      slotIndex++;
    }
  }

  // Attach the eight engine emergency sites to the nearest building.
  for (const s of SITES) {
    let best = buildings[0], bestD = Infinity;
    for (const b of buildings) {
      const d = Math.hypot(b.x - s.x, b.z - s.z);
      if (d < bestD) { bestD = d; best = b; }
    }
    best.siteId = s.id;
    best.name = s.name;
    if (s.kind === 'hospital') best.type = 'clinic';
    if (s.kind === 'commercial' && best.type === 'home') best.type = 'shop';
    if (best.h < 5) best.h = 5.5;
  }
  // Make sure civic landmarks exist in the civic district.
  const civic = buildings.filter((b) => b.district === 'civic');
  const wanted = ['hq', 'hospital', 'firestation', 'police', 'government', 'clinic', 'school'];
  let wi = 0;
  for (const b of civic) {
    if (wanted[wi] && !buildings.some((x) => x.type === wanted[wi] && x !== b && x.siteId == null || x.type === wanted[wi] && x === b)) {
      if (b.siteId == null) { b.type = wanted[wi] === 'school' ? 'government' : wanted[wi]; wi++; }
    }
  }

  // Evacuation zones: the four parks plus two edge staging points.
  const evacPoints = parks.map((p, i) => ({ id: `EV-${i + 1}`, name: p.name, x: p.x, z: p.z, radius: p.r }));
  evacPoints.push({ id: 'EV-5', name: 'North Staging Area', x: 50, z: 2, radius: 3.2 });
  evacPoints.push({ id: 'EV-6', name: 'South Staging Area', x: 50, z: 98, radius: 3.2 });

  const intersections = Object.entries(NODES).map(([id, n], i) => ({
    id, x: n.x, z: n.z, signal: true, name: ['North-West', 'North', 'North-East', 'West', 'Central', 'East', 'South-West', 'South', 'South-East'][i] + ' Junction',
  }));

  return {
    widthMeters: CITY_WIDTH_METERS, metersPerUnit: METERS_PER_UNIT, districts: DISTRICTS,
    buildings, parks, evacPoints, intersections,
    counts: { buildings: buildings.length, parks: parks.length, districts: DISTRICTS.length, intersections: intersections.length },
  };
}

// ------------------------------------------------------------------ routing helpers
function nearestNode(pos) {
  let best = 'n4', bestD = Infinity;
  for (const [id, n] of Object.entries(NODES)) {
    const d = Math.hypot(n.x - pos.x, n.z - pos.z);
    if (d < bestD) { bestD = d; best = id; }
  }
  return best;
}

function nodePathAvoid(sim, from, to, avoidSet) {
  if (from === to) return [from];
  // Dijkstra over engine road graph; skip blocked edges and heavily penalise hazard nodes.
  const dist = {}, prev = {}, done = new Set();
  for (const id of Object.keys(NODES)) dist[id] = Infinity;
  dist[from] = 0;
  while (true) {
    let u = null, ud = Infinity;
    for (const id of Object.keys(NODES)) if (!done.has(id) && dist[id] < ud) { ud = dist[id]; u = id; }
    if (!u) break;
    if (u === to) break;
    done.add(u);
    for (const e of EDGES) {
      let v = null;
      if (e[0] === u) v = e[1]; else if (e[1] === u) v = e[0]; else continue;
      if (sim.blocked.has(`${e[0]}|${e[1]}`) || sim.blocked.has(`${e[1]}|${e[0]}`)) continue;
      let w = Math.hypot(NODES[u].x - NODES[v].x, NODES[u].z - NODES[v].z);
      if (avoidSet && avoidSet.has(v) && v !== to) w += 500;
      if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; prev[v] = u; }
    }
  }
  if (dist[to] === Infinity) return null;
  const path = [to];
  let cur = to;
  while (cur !== from) { cur = prev[cur]; path.unshift(cur); }
  return path;
}

function laneOffset(a, b, lane) {
  // Offset waypoints to the right-hand lane of the road segment.
  const dx = b.x - a.x, dz = b.z - a.z;
  const len = Math.hypot(dx, dz) || 1;
  return { x: (-dz / len) * lane, z: (dx / len) * lane };
}
function edgeAxis(a, b) { return Math.abs(b.x - a.x) >= Math.abs(b.z - a.z) ? 'ew' : 'ns'; }

function buildRoadPath(sim, from, to, { lane = 0, avoidSet = null } = {}) {
  const sn = nearestNode(from), tn = nearestNode(to);
  const np = nodePathAvoid(sim, sn, tn, avoidSet);
  if (!np) return null;
  const points = [];
  if (lane === 0) {
    points.push({ x: from.x, z: from.z });
    for (let i = 1; i < np.length; i++) points.push({ x: NODES[np[i]].x, z: NODES[np[i]].z });
    points.push({ x: to.x, z: to.z });
    return points;
  }
  // First go from current position to the lane point near the first node.
  const first = NODES[np[0]];
  const next = np[1] ? NODES[np[1]] : { x: to.x, z: to.z };
  const off1 = laneOffset(first, next, lane);
  if (Math.hypot(from.x - first.x, from.z - first.z) > 1.5) {
    points.push({ x: from.x, z: from.z });
    points.push({ x: first.x + off1.x * 0.6, z: first.z + off1.z * 0.6 });
  }
  for (let i = 0; i < np.length; i++) {
    const cur = NODES[np[i]];
    const prv = i > 0 ? NODES[np[i - 1]] : null;
    const nxt = i < np.length - 1 ? NODES[np[i + 1]] : null;
    if (prv) { const o = laneOffset(prv, cur, lane); points.push({ x: cur.x + o.x, z: cur.z + o.z }); }
    if (nxt) { const o = laneOffset(cur, nxt, lane); points.push({ x: cur.x + o.x, z: cur.z + o.z }); }
  }
  const last = NODES[np[np.length - 1]];
  const prevNode = np.length > 1 ? NODES[np[np.length - 2]] : null;
  const offEnd = prevNode ? laneOffset(prevNode, last, lane) : { x: 0, z: 0 };
  points.push({ x: last.x + offEnd.x, z: last.z + offEnd.z });
  points.push({ x: to.x, z: to.z });
  return points.filter((p, i, arr) => i === 0 || Math.hypot(p.x - arr[i - 1].x, p.z - arr[i - 1].z) > 0.3);
}

function distPointSegment(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  if (l2 === 0) return Math.hypot(p.x - a.x, p.z - a.z);
  let t = ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz));
}

// ------------------------------------------------------------------ CityLife
export class CityLife {
  constructor(sim, opts = {}) {
    this.sim = sim;
    this.layout = buildCityLayout(opts.layoutSeed ?? 2026);
    this.rng = new RNG((opts.seed ?? sim.config.seed ?? 1) * 7919 + 17);
    this.citizenCount = opts.citizenCount ?? 120;
    this.vehicleCount = opts.vehicleCount ?? 24;
    this.wind = { angle: 0.7, speed: 0.6 };
    this.t = 0;
    this.nextMessageId = 0;
    this.messages = [];
    this.conversations = [];
    this.nextConversationId = 0;
    this.nextDecisionQueue = [];
    this.stats = {
      alerts: 0, warnings: 0, conversations: 0, rescued: 0, evacuations: 0, resettled: 0,
      carTrips: 0, carTripsCompleted: 0, citizenDecisionLog: 0,
    };
    this.processedIncidents = new Set();
    this.warnedIncidents = new Set();
    this.citizens = [];
    this.citizenById = new Map();
    this.vehicles = [];
    this.vehicleById = new Map();
    this.buildingById = new Map(this.layout.buildings.map((b) => [b.id, b]));
    this.evacById = new Map(this.layout.evacPoints.map((e) => [e.id, e]));
    this.buildPopulation();
    this.buildVehicles();
    this.assignInitialPlaces();
    this.sim.logEvent('system', 'ENV', `Living city ready: ${this.citizens.length} citizens, ${this.vehicles.length} civilian vehicles, ${this.layout.buildings.length} buildings in ${this.layout.districts.length} districts`);
  }

  // ---------------------------------------------------------------- setup
  buildPopulation() {
    const rng = this.rng;
    const homes = this.layout.buildings.filter((b) => b.district === 'residential' || b.type === 'apartment');
    const works = this.layout.buildings.filter((b) => ['office', 'shop', 'mall', 'factory', 'warehouse', 'hospital', 'clinic', 'hq', 'firestation', 'police', 'government', 'school', 'restaurant', 'depot', 'busstation'].includes(b.type));
    const schools = this.layout.buildings.filter((b) => b.district === 'residential');
    const usedNames = new Set();
    for (let i = 0; i < this.citizenCount; i++) {
      const id = `C-${String(i + 1).padStart(3, '0')}`;
      let name;
      do { name = `${rng.pick(FIRST_NAMES)} ${rng.pick(LAST_NAMES)}`; } while (usedNames.has(name));
      usedNames.add(name);
      const personality = PERSONALITY_KEYS[i % PERSONALITY_KEYS.length];
      const home = homes[i % homes.length];
      const work = works[Math.floor(rng.float() * works.length)];
      const homeBase = i % 3 === 0 ? schools[i % schools.length] || home : home;
      const c = {
        id, name, personality, profile: PERSONALITIES[personality],
        homeId: homeBase.id, workId: work.id, schoolId: personality === 'routine' && i % 6 === 0 ? homeBase.id : null,
        appearance: {
          shirt: rng.pick(SHIRTS), pants: rng.pick(PANTS), skin: rng.pick(SKINS), hat: rng.pick(HATS),
          scale: Math.round(rng.range(0.9, 1.08) * 100) / 100,
        },
        pos: { x: homeBase.x, z: homeBase.z }, heading: rng.range(0, Math.PI * 2),
        baseSpeed: Math.round(rng.range(2.0, 2.8) * 100) / 100,
        activity: 'idle', activityLabel: 'Idle', destination: null, path: [], pathVersion: -1,
        mode: 'walk', vehicleId: null, atBuildingId: homeBase.id,
        emotion: { fear: 0, calm: 70 }, urgency: 0,
        awarenessIncidentId: null, awareOf: null,
        memory: [], decisions: [],
        relations: [], speech: null, speechUntil: 0,
        schedule: [], scheduleIndex: 0, nextScheduleAt: rng.range(3, 9),
        cooldownTalkAt: rng.range(2, 8), nextChatterAt: rng.range(8, 25),
        rescueIncidentId: null, rescuedAt: null, seekingHelpTimer: 0, enterTimer: 0, exitTimer: 0,
        evacTargetId: null, warnedAt: null, currentHazardId: null, noticedHazard: new Set(),
        visible: true, stepPhase: rng.range(0, Math.PI * 2), lastEvent: '',
      };
      // Schedule template: repeating day slots with individual starting offset.
      c.schedule = [
        { kind: 'work', duration: rng.range(9, 16) },
        { kind: 'errand', duration: rng.range(5, 10) },
        { kind: 'leisure', duration: rng.range(6, 12) },
        { kind: 'home', duration: rng.range(6, 12) },
      ];
      c.scheduleIndex = i % c.schedule.length;
      c.nextScheduleAt = c.scheduleIndex === 0 && i % 4 === 0 ? rng.range(0.8, 6) : rng.range(4, 18);
      this.citizens.push(c);
      this.citizenById.set(id, c);
    }
    // Relationships: neighbours, co-workers and friends.
    for (const c of this.citizens) {
      const candidates = this.citizens.filter((o) => o !== c && (o.homeId === c.homeId || o.workId === c.workId));
      const pool = candidates.length >= 3 ? candidates : this.citizens.filter((o) => o !== c);
      const picks = new Set();
      for (let k = 0; k < 3; k++) picks.add(rng.pick(pool));
      c.relations = [...picks].map((o, idx) => ({ citizenId: o.id, type: o.homeId === c.homeId ? 'neighbour' : o.workId === c.workId ? 'co-worker' : 'friend', since: idx }));
    }
  }

  buildVehicles() {
    const rng = this.rng;
    // Drivers: routine, social and cautious citizens (one car each).
    const driverPool = this.citizens.filter((c) => ['routine', 'social', 'cautious', 'helpful'].includes(c.personality)).slice(0, this.vehicleCount);
    for (let i = 0; i < this.vehicleCount; i++) {
      const driver = driverPool[i % driverPool.length];
      const home = this.buildingById.get(driver.homeId);
      const v = {
        id: `CAR-${String(i + 1).padStart(2, '0')}`, type: 'civilian',
        color: CAR_COLORS[i % CAR_COLORS.length], driverId: driver.id,
        pos: { x: home.x + 4.2, z: home.z + 3.1 }, heading: 0, speed: 0, maxSpeed: rng.range(6.4, 7.8),
        state: 'parked', path: [], target: null, targetBuildingId: null, intent: null,
        blockedTimer: 0, yieldTimer: 0, waitSignal: false, tripStart: null, parkedAt: driver.homeId,
        tripCount: 0, visible: true,
      };
      this.vehicles.push(v);
      this.vehicleById.set(v.id, v);
      if (!driver.vehicleId) driver.vehicleId = v.id;
    }
    // Additional drivers if vehicleCount exceeds the pool: reuse citizens as secondary car owners.
    let extra = 0;
    for (const v of this.vehicles) {
      if (!this.citizenById.get(v.driverId).vehicleId) this.citizenById.get(v.driverId).vehicleId = v.id;
      extra++;
    }
  }

  assignInitialPlaces() {
    const rng = this.rng;
    for (const c of this.citizens) {
      const home = this.buildingById.get(c.homeId);
      const work = this.buildingById.get(c.workId);
      // Start around home and work entrances, spread around the building.
      const around = rng.float() < 0.55 ? home : work;
      const ang = rng.range(0, Math.PI * 2);
      const rad = rng.range(3.4, 5.2);
      c.pos = { x: Math.min(98, Math.max(2, around.x + Math.cos(ang) * rad)), z: Math.min(98, Math.max(2, around.z + Math.sin(ang) * rad)) };
      c.atBuildingId = around.id;
      c.activity = around === home ? 'at_home' : 'working';
      c.activityLabel = around === home ? 'At home' : 'At work';
      c.heading = rng.range(0, Math.PI * 2);
      if (c.vehicleId) {
        const car = this.vehicleById.get(c.vehicleId);
        if (car) {
          c.pos = { x: car.pos.x + 1.4, z: car.pos.z + 0.6 };
          c.atBuildingId = home.id; c.activity = 'at_home'; c.activityLabel = `At home (${home.name})`;
          c.scheduleIndex = 0; c.nextScheduleAt = rng.range(0.4, 4.5);
          c.heading = Math.atan2(car.pos.x - c.pos.x, car.pos.z - c.pos.z);
        }
      }
      c.decisions.push({ t: 0, text: `Started day ${c.atBuildingId === home.id && c.activityLabel.startsWith('At home') ? 'at home' : around === home ? 'at home' : 'at work'} (${around.name})` });
    }
    // Seed a few visible conversations at parks so the city is alive at t = 0.
    const park = this.layout.parks[0];
    const social = this.citizens.filter((c) => ['social', 'curious', 'helpful'].includes(c.personality)).slice(0, 6);
    for (let i = 0; i + 1 < social.length; i += 2) {
      const a = social[i], b = social[i + 1];
      const base = park || { x: 50, z: 50 };
      a.pos = { x: base.x + 1.1 * (i + 1), z: base.z + 0.4 };
      b.pos = { x: base.x + 1.1 * (i + 1) + 1.0, z: base.z + 0.8 };
      a.atBuildingId = null; b.atBuildingId = null;
      a.activity = 'talking'; a.activityLabel = 'Talking with a neighbour';
      b.activity = 'talking'; b.activityLabel = 'Talking with a neighbour';
      this.startConversation(a, b, 'greeting', 1, true);
    }
  }

  // ---------------------------------------------------------------- helpers
  hazardRadius(inc) {
    if (inc.status === 'completed') return 0;
    const severity = inc.severity || 1;
    return inc.type === 'fire' ? 9 + severity * 2.2 : inc.type === 'rescue' ? 7 + severity * 1.2 : 5 + severity;
  }
  activeHazards() {
    return this.sim.incidents.filter((i) => i.status !== 'completed');
  }
  hazardAvoidSet() {
    const avoid = new Set();
    for (const inc of this.activeHazards()) {
      const r = this.hazardRadius(inc) + 2;
      for (const [id, n] of Object.entries(NODES)) {
        if (Math.hypot(n.x - inc.x, n.z - inc.z) <= r) avoid.add(id);
      }
    }
    return avoid;
  }
  nearestHazard(pos) {
    let best = null, bestD = Infinity;
    for (const inc of this.activeHazards()) {
      const d = Math.hypot(inc.x - pos.x, inc.z - pos.z) - this.hazardRadius(inc);
      if (d < bestD) { bestD = d; best = inc; }
    }
    return best ? { incident: best, distance: bestD } : null;
  }
  nearestEvac(pos, hazard = null) {
    let best = null, bestD = Infinity;
    for (const e of this.layout.evacPoints) {
      let d = Math.hypot(e.x - pos.x, e.z - pos.z);
      if (hazard) {
        const dh = Math.hypot(e.x - hazard.x, e.z - hazard.z);
        if (dh < this.hazardRadius(hazard) + 6) d += 120; // never evacuate into the hazard zone
      }
      if (d < bestD) { bestD = d; best = e; }
    }
    return best;
  }
  building(id) { return this.buildingById.get(id) || null; }
  nearestBuilding(pos) {
    let best = null, bestD = Infinity;
    for (const b of this.layout.buildings) {
      const d = Math.hypot(b.x - pos.x, b.z - pos.z);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  }
  citizensInBuilding(id) {
    return this.citizens.filter((c) => c.homeId === id || c.workId === id || c.atBuildingId === id);
  }
  vehicleByIdLookup(id) { return this.vehicleById.get(id) || null; }
  citizenName(id) {
    if (id === 'ENV') return 'City sensors';
    if (id === 'C-1') return 'Emergency Coordinator';
    if (id === 'citizens') return 'All citizens';
    const c = this.citizenById.get(id);
    if (c) return `${c.name} (${c.id})`;
    if (id === 'TRUCK-1') return 'Supply truck';
    const a = this.sim.agentById(id);
    return a ? a.name : id;
  }

  noteDecision(c, text, kind = 'decision') {
    const t = Math.round(this.sim.t * 10) / 10;
    c.decisions.push({ t, text });
    if (c.decisions.length > 8) c.decisions.shift();
    c.lastEvent = text;
    this.stats.citizenDecisionLog++;
    if (kind === 'memory') this.remember(c, text);
  }
  remember(c, text) {
    c.memory.push({ t: Math.round(this.sim.t * 10) / 10, text });
    if (c.memory.length > 8) c.memory.shift();
  }
  cityMessage({ from, to, type, priority = 'normal', incidentId = null, text, status = 'sending', delay = 0.25 }) {
    const m = {
      id: ++this.nextMessageId, t: Math.round(this.sim.t * 10) / 10, from, to, type, priority, incidentId,
      text, status, deliverAt: Math.round((this.sim.t + delay) * 100) / 100, ackAt: null, ackBy: null, city: true,
    };
    this.messages.push(m);
    if (this.messages.length > 300) this.messages.shift();
    return m;
  }
  say(c, text, duration = 2.8) {
    c.speech = text;
    c.speechUntil = this.sim.t + duration;
  }
  placeLabel(b) { return b ? b.name : 'the street'; }

  // ---------------------------------------------------------------- conversations
  startConversation(a, b, topic, priority = 1, initial = false) {
    if (!a || !b || a.id === b.id) return null;
    const conv = { id: ++this.nextConversationId, aId: a.id, bId: b.id, topic, priority, startedAt: this.sim.t, lines: [] };
    const hazard = this.nearestHazard(a.pos);
    let lines;
    if (topic === 'incident' && hazard) {
      const inc = hazard.incident;
      lines = [
        [a, `Did you see the ${INCIDENT_WORD[inc.type] || 'emergency'} at ${inc.siteName}? I am keeping away from it.`],
        [b, 'Yes, I heard the alert. We should move towards the evacuation point.'],
      ];
      this.remember(b, `Heard about ${inc.id} from ${a.name}`);
    } else if (topic === 'alert' && hazard) {
      const inc = hazard.incident;
      lines = [
        [a, `There is smoke near ${inc.siteName}. Please move to a safe place!`],
        [b, 'Thanks. I will stay away from that street.'],
      ];
      b.awareOf = inc.id;
      this.remember(b, `${a.name} warned me about ${inc.id}`);
    } else {
      lines = [
        [a, rngLine(this.rng, ['Lovely weather for a walk today.', 'Are you heading to the market?', 'The buses are running late again.', 'Have you tried the new cafe near Central Plaza?', 'Nice day to sit in the park.'])],
        [b, rngLine(this.rng, ['Yes, it is a calm day in the city.', 'I am just taking a short break.', 'I might visit the shops later.', 'The park is peaceful this morning.', 'I will head home before evening.'])],
      ];
    }
    for (const [speaker, text] of lines) {
      conv.lines.push({ from: speaker.id, t: Math.round((this.sim.t + (initial ? 0 : 0.8)) * 10) / 10, text });
    }
    this.conversations.push(conv);
    if (this.conversations.length > 40) this.conversations.shift();
    this.stats.conversations++;
    const seen = new Set([a.id, b.id]);
    if (!initial || this.stats.conversations <= 3) {
      this.say(a, lines[0][1], 3.0);
      this.say(b, lines[1][1], 3.0);
    }
    for (const [speaker, text] of lines) {
      const other = speaker === a ? b : a;
      if (topic !== 'greeting' || this.stats.conversations % 4 === 0) {
        this.cityMessage({ from: speaker.id, to: other.id, type: 'conversation', priority: priority >= 3 ? 'high' : 'normal', incidentId: hazard && /smoke|fire|alert|evacuation|emergency/i.test(text) ? hazard.incident.id : null, text, delay: 0.15 });
      }
    }
    a.cooldownTalkAt = this.sim.t + this.rng.range(16, 30);
    b.cooldownTalkAt = this.sim.t + this.rng.range(16, 30);
    if (a.activity === 'talking') a.activityLabel = 'Talking with a neighbour';
    if (b.activity === 'talking') b.activityLabel = 'Talking with a neighbour';
    a.heading = Math.atan2(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
    b.heading = Math.atan2(a.pos.x - b.pos.x, a.pos.z - b.pos.z);
    if (!initial && seen.size && topic !== 'greeting' && this.stats.conversations % 3 === 0) {
      this.sim.logEvent('city', a.id, `${a.name} and ${b.name}: "${lines[0][1]}"`);
    }
    return conv;
  }

  // ---------------------------------------------------------------- emergency reaction
  noticeIncident(c, inc, distance) {
    if (c.noticedHazard.has(inc.id)) return;
    c.noticedHazard.add(inc.id);
    if (c.noticedHazard.size > 12) c.noticedHazard.clear();
    c.awarenessIncidentId = inc.id;
    c.awareOf = inc.id;
    c.memory.push({ t: Math.round(this.sim.t * 10) / 10, text: `Noticed ${INCIDENT_WORD[inc.type] || 'emergency'} ${inc.id} at ${inc.siteName}` });
    if (c.memory.length > 8) c.memory.shift();
    const p = c.personality;
    // Trapped / injured: only people inside the affected building (up to two per incident).
    const hazardR = this.hazardRadius(inc);
    const insideHazard = distance <= hazardR + 1.5;
    const siteBuilding = [...this.buildingById.values()].find((b) => b.siteId === inc.siteId);
    const atAffectedBuilding = siteBuilding && c.atBuildingId === siteBuilding.id;
    if (atAffectedBuilding && (inc.type === 'rescue' || inc.type === 'medical')) {
      inc._trapped = inc._trapped || new Set();
      if (inc._trapped.size < 2 && !inc._trapped.has(c.id)) {
        inc._trapped.add(c.id);
        this.seekHelp(c, inc);
        return;
      }
    }
    if (inc.type === 'fire' && insideHazard) {
      this.noteDecision(c, `Fire very close at ${inc.siteName}; running to safety`, 'memory');
      this.reportIncident(c, inc, 'I can see flames and smoke from here!');
      this.evacuate(c, inc, 'fleeing the fire');
      return;
    }
    if (p === 'anxious') {
      this.noteDecision(c, `Anxious about ${inc.id} at ${inc.siteName}; seeking safety immediately`, 'memory');
      this.reportIncident(c, inc, 'I heard an alarm and saw smoke. Please send help!');
      this.eachNearby(c, 5, (o) => this.warnNeighbour(c, o, inc));
      this.evacuate(c, inc, 'anxious reaction');
    } else if (p === 'cautious') {
      const far = distance > hazardR + 14 && inc.severity < 2;
      if (far) {
        this.noteDecision(c, `Cautious: avoiding ${inc.siteName}; choosing a safer route`, 'memory');
        c.activity = 'avoiding'; c.activityLabel = 'Avoiding the hazard area';
        c.path = []; // route recalculation avoids hazard nodes
      } else {
        this.noteDecision(c, `Cautious: ${inc.id} is too close; leaving early for ${this.nearestEvac(c.pos, inc).name}`, 'memory');
        this.reportIncident(c, inc, 'Smoke is visible near the building. I am moving away.');
        this.evacuate(c, inc, 'cautious early evacuation');
      }
    } else if (p === 'curious') {
      const top = this.viewpoint(c, inc, hazardR + 5);
      c.activity = 'curious_watching'; c.activityLabel = `Watching ${inc.id} from a safe distance`;
      c.destination = { x: top.x, z: top.z, kind: 'viewpoint', label: `Viewpoint near ${inc.siteName}` };
      c.path = buildRoadPath(this.sim, c.pos, top, { lane: 1.8, avoidSet: this.hazardAvoidSet() }) || [];
      c.pathVersion = this.sim.roadVersion;
      this.noteDecision(c, `Curious about ${inc.id}; moving to a safe viewpoint near ${inc.siteName}`, 'memory');
      if (inc.severity >= 3) this.evacuate(c, inc, 'curious but severity escalated');
    } else if (p === 'helpful') {
      c.activity = 'helping'; c.activityLabel = `Helping near ${inc.siteName}`;
      this.noteDecision(c, `Helpful: reporting ${inc.id} and alerting neighbours before moving away`, 'memory');
      this.reportIncident(c, inc, `Smoke detected near ${inc.siteName}. People may need help.`);
      this.eachNearby(c, 8, (o) => this.warnNeighbour(c, o, inc));
      const guide = this.nearestEvac(c.pos, inc);
      c.safePoint = { x: guide.x, z: guide.z, kind: 'evac', label: `${guide.name} (evacuation point)` };
      c.activityUntil = this.sim.t + 4.5;
    } else if (p === 'social') {
      c.activity = 'alerting'; c.activityLabel = 'Alerting nearby citizens';
      this.noteDecision(c, `Social: telling neighbours about ${inc.id} at ${inc.siteName}`, 'memory');
      let told = 0;
      this.eachNearby(c, 8, (o) => { if (told < 2) { told++; this.warnNeighbour(c, o, inc); } });
      if (!told) this.reportIncident(c, inc, 'There is smoke near the building. Please check.');
      c.activityUntil = this.sim.t + 3.0;
    } else {
      // Routine-driven: keeps the schedule until warned or until danger is close.
      this.noteDecision(c, `Routine: noticed ${inc.id} but continuing the schedule`);
      if (distance <= hazardR + 2) {
        this.noteDecision(c, `Routine interrupted: ${inc.id} is too close; evacuating`, 'memory');
        this.evacuate(c, inc, 'routine interrupted by danger');
      }
    }
  }
  seekHelp(c, inc) {
    if (c.activity === 'seeking_help' || c.activity === 'evacuating') return;
    c.activity = 'seeking_help';
    c.activityLabel = inc.type === 'medical' ? 'Injured and waiting for medical help' : 'Trapped and waiting for rescue';
    c.rescueIncidentId = inc.id;
    c.path = [];
    c.seekingHelpTimer = 0;
    // Move close to the incident building entrance so rescue can reach them.
    const b = this.buildingById.get([...this.buildingById.values()].find((x) => x.siteId === inc.siteId)?.id);
    if (b) c.pos = { x: b.x + 3.5, z: b.z + 3.0 };
    this.noteDecision(c, `Trapped / injured near ${inc.siteName}; calling for help`, 'memory');
    this.cityMessage({ from: c.id, to: 'C-1', type: 'request', priority: 'critical', incidentId: inc.id, text: `Please help! I am at ${inc.siteName} and cannot get out.`, delay: 0.3 });
  }
  reportIncident(c, inc, text) {
    inc._cityAlerts = inc._cityAlerts || 0;
    if (inc._cityAlerts >= 2) return;
    inc._cityAlerts++;
    c.reportedIncidentId = inc.id;
    this.cityMessage({ from: c.id, to: 'C-1', type: 'alert', priority: inc.type === 'fire' ? 'critical' : 'high', incidentId: inc.id, text: `Smoke detected near ${inc.siteName}. ${text}`, delay: 0.35 });
    this.stats.alerts++;
    this.sim.logEvent('city', c.id, `${c.name} reports: "${text}" (${inc.id} at ${inc.siteName})`);
  }
  warnNeighbour(c, other, inc) {
    if (!other || other.id === c.id) return;
    if (other.activity === 'evacuating' || other.activity === 'sheltering' || other.activity === 'seeking_help') return;
    if (other.warnedAt && other.warnedAt >= this.sim.t - 4) return;
    other.warnedAt = this.sim.t;
    other.awareOf = inc.id;
    other.awarenessIncidentId = inc.id;
    other.noticedHazard.add(inc.id);
    this.remember(other, `${c.name} warned me about ${inc.id} at ${inc.siteName}`);
    const p = other.personality;
    if (p === 'routine' || p === 'social') {
      this.noteDecision(other, `Warned by ${c.name} about ${inc.id}; following the safety instruction`, 'memory');
      this.evacuate(other, inc, 'warned by a neighbour');
    } else if (p === 'curious') {
      this.noteDecision(other, `Told about ${inc.id}; keeping a safe distance`);
    } else if (p === 'cautious' || p === 'anxious') {
      this.evacuate(other, inc, 'warned by a neighbour');
    }
    this.cityMessage({ from: c.id, to: other.id, type: 'alert', priority: 'high', incidentId: inc.id, text: `Smoke near ${inc.siteName}! Move towards ${this.nearestEvac(other.pos, inc).name}.`, delay: 0.15 });
  }
  eachNearby(c, radius, fn) {
    let n = 0;
    for (const o of this.citizens) {
      if (o.id === c.id) continue;
      if (Math.hypot(o.pos.x - c.pos.x, o.pos.z - c.pos.z) <= radius) { fn(o); if (++n >= 3) break; }
    }
  }
  viewpoint(c, inc, dist) {
    const dx = c.pos.x - inc.x, dz = c.pos.z - inc.z;
    const l = Math.hypot(dx, dz) || 1;
    return {
      x: Math.min(98, Math.max(2, inc.x + (dx / l) * dist)),
      z: Math.min(98, Math.max(2, inc.z + (dz / l) * dist)),
    };
  }
  evacuate(c, inc, reason, quiet = false) {
    if (c.activity === 'evacuating' && c.evacTargetId) return;
    const ev = this.nearestEvac(c.pos, inc);
    c.evacTargetId = ev.id;
    c.destination = { x: ev.x, z: ev.z, kind: 'evac', label: `${ev.name} (evacuation point)` };
    c.emotion.fear = Math.min(100, c.emotion.fear + 45);
    c.urgency = 1;
    this.stats.evacuations++;
    this.remember(c, `Evacuating to ${ev.name} (${reason})`);
    c.awarenessIncidentId = inc ? inc.id : null;
    const car = c.vehicleId ? this.vehicleById.get(c.vehicleId) : null;
    if (car && car.driverId === c.id && (c.mode === 'driving' || c.mode === 'to_car' || c.mode === 'entering')) {
      // Drivers evacuate with their vehicle.
      c.activity = 'evacuating';
      c.activityLabel = `Evacuating by car to ${ev.name}`;
      if (c.mode === 'driving') {
        car.target = { x: ev.x, z: ev.z }; car.targetBuildingId = null; car.intent = 'evacuating';
        car.path = buildRoadPath(this.sim, car.pos, car.target, { lane: 1.5, avoidSet: this.hazardAvoidSet() }) || [];
      }
      if (!quiet) this.noteDecision(c, `Driving ${car.id} to ${ev.name}: ${reason}`);
      return;
    }
    c.activity = 'evacuating';
    c.activityLabel = `Evacuating to ${ev.name}`;
    c.pos; // no-op keeps explicit flow
    c.path = buildRoadPath(this.sim, c.pos, ev, { lane: 2.0, avoidSet: this.hazardAvoidSet() }) || [];
    c.pathVersion = this.sim.roadVersion;
    if (!quiet) this.noteDecision(c, `Moving to ${ev.name}: ${reason}`);
  }
  releaseVehicle(c, ev) {
    // If a driver has to evacuate on foot, park the car where it is.
    if (!c.vehicleId) return;
    const v = this.vehicleById.get(c.vehicleId);
    if (v && v.driverId === c.id && v.state === 'driving') { v.state = 'parked'; v.path = []; v.speed = 0; }
    c.mode = 'walk';
  }
  endEmergencyFor(c) {
    // Return to a normal schedule once no hazard threatens the citizen.
    const home = this.buildingById.get(c.homeId);
    c.activity = 'returning'; c.activityLabel = `Returning home (${home.name})`;
    c.destination = { x: home.x + 3.5, z: home.z + 3.0, kind: 'home', label: home.name, buildingId: home.id };
    c.path = buildRoadPath(this.sim, c.pos, c.destination, { lane: 1.8 }) || [];
    c.pathVersion = this.sim.roadVersion;
    c.evacTargetId = null;
    c.urgency = 0;
    this.stats.resettled++;
    c.memory.push({ t: Math.round(this.sim.t * 10) / 10, text: 'Emergency over; returning to daily routine' });
    if (c.memory.length > 8) c.memory.shift();
  }

  // ---------------------------------------------------------------- schedules and walking
  nextDestination(c) {
    const slot = c.schedule[c.scheduleIndex % c.schedule.length];
    const rng = this.rng;
    let b;
    if (slot.kind === 'work') b = this.buildingById.get(c.schoolId || c.workId);
    else if (slot.kind === 'home') b = this.buildingById.get(c.homeId);
    else if (slot.kind === 'errand') {
      const shops = this.layout.buildings.filter((x) => ['shop', 'restaurant', 'mall', 'clinic', 'parking', 'busstation'].includes(x.type));
      b = rng.pick(shops);
    } else {
      // leisure: park, friend's home or shop; social citizens prefer visiting friends.
      if (c.personality === 'social' && c.relations.length && rng.float() < 0.6) {
        const rel = rng.pick(c.relations);
        const friend = this.citizenById.get(rel.citizenId);
        const fb = friend ? this.buildingById.get(friend.workId) : null;
        if (fb) b = fb;
      }
      if (!b) {
        const park = rng.pick(this.layout.parks);
        if (park) {
          const ang = rng.range(0, Math.PI * 2), rad = rng.range(0.8, park.r - 0.6);
          return { x: park.x + Math.cos(ang) * rad, z: park.z + Math.sin(ang) * rad, kind: 'park', label: park.name, buildingId: null };
        }
        b = rng.pick(this.layout.buildings);
      }
    }
    const ang = rng.range(0, Math.PI * 2), rad = rng.range(3.2, 5.0);
    return { x: Math.min(98, Math.max(2, b.x + Math.cos(ang) * rad)), z: Math.min(98, Math.max(2, b.z + Math.sin(ang) * rad)), kind: slot.kind, label: b.name, buildingId: b.id, workSlot: slot.kind };
  }

  startActivity(c, dest) {
    c.destination = dest;
    const dist = Math.hypot(dest.x - c.pos.x, dest.z - c.pos.z);
    // Drivers use their car for long trips if it is parked nearby.
    const car = c.vehicleId ? this.vehicleById.get(c.vehicleId) : null;
    if (car && car.driverId === c.id && dist > 22 && car.state === 'parked' && Math.hypot(car.pos.x - c.pos.x, car.pos.z - c.pos.z) < 9) {
      c.mode = 'to_car';
      c.activity = 'commuting';
      c.activityLabel = `Walking to car ${car.id} (${dest.kind === 'work' ? 'commute' : 'errand'})`;
      c.path = [{ x: car.pos.x + 1.4, z: car.pos.z + 0.6 }];
      c.pathVersion = this.sim.roadVersion;
      this.noteDecision(c, `Going to ${car.id} to drive to ${dest.label}`);
    } else {
      c.mode = 'walk';
      c.activity = dest.kind === 'work' ? 'commuting' : dest.kind === 'home' ? 'returning' : 'walking';
      c.activityLabel = dest.kind === 'work' ? `Commuting to ${dest.label}` : dest.kind === 'home' ? `Heading home (${dest.label})` : `Walking to ${dest.label}`;
      c.atBuildingId = null;
      c.path = buildRoadPath(this.sim, c.pos, dest, { lane: 1.8, avoidSet: c.personality === 'cautious' ? this.hazardAvoidSet() : null }) || [];
      c.pathVersion = this.sim.roadVersion;
    }
  }

  advanceAlongPath(entity, speed, dt) {
    let remaining = speed * dt;
    while (remaining > 0 && entity.path.length) {
      const p = entity.path[0];
      const dx = p.x - entity.pos.x, dz = p.z - entity.pos.z;
      const d = Math.hypot(dx, dz);
      if (d <= remaining) {
        entity.pos.x = p.x; entity.pos.z = p.z;
        entity.path.shift();
        remaining -= d;
      } else {
        entity.pos.x += (dx / d) * remaining;
        entity.pos.z += (dz / d) * remaining;
        entity.heading = Math.atan2(dx, dz);
        remaining = 0;
      }
    }
    return entity.path.length === 0;
  }

  updateCitizen(c, dt) {
    // Sync speech expiry.
    if (c.speech && this.sim.t >= c.speechUntil) c.speech = null;
    // Sync emotion decay.
    const haz = this.nearestHazard(c.pos);
    const closeDist = haz ? haz.distance : 999;
    if (closeDist < 6) c.emotion.fear = Math.min(100, c.emotion.fear + 18 * dt);
    else if (c.activity === 'sheltering') c.emotion.fear = Math.max(5, c.emotion.fear - 6 * dt);
    else c.emotion.fear = Math.max(0, c.emotion.fear - 1.5 * dt);
    c.emotion.calm = Math.max(0, Math.min(100, 100 - c.emotion.fear));
    c.urgency = c.activity === 'evacuating' || c.activity === 'seeking_help' ? 1 : c.activity === 'curious_watching' || c.activity === 'helping' || c.activity === 'alerting' ? 0.6 : 0.1;

    // Hazard awareness (skipped while inside a car; the driver reacts through traffic rules).
    if (c.mode !== 'driving' && c.activity !== 'sheltering' && c.activity !== 'seeking_help') {
      for (const inc of this.activeHazards()) {
        const d = Math.hypot(inc.x - c.pos.x, inc.z - c.pos.z) - this.hazardRadius(inc);
        const awareness = c.profile.awareness + (c.warnedAt && c.warnedAt > this.sim.t - 3 ? 100 : 0);
        if (d <= awareness) this.noticeIncident(c, inc, d);
      }
    }

    // Driver waiting / exiting / entering car states.
    if (c.mode === 'driving') {
      const v = this.vehicleById.get(c.vehicleId);
      if (v) { c.pos.x = v.pos.x; c.pos.z = v.pos.z; c.heading = v.heading; }
      return;
    }
    if (c.mode === 'entering') {
      c.enterTimer -= dt;
      if (c.enterTimer <= 0) {
        const v = this.vehicleById.get(c.vehicleId);
        if (v) {
          c.mode = 'driving';
          c.activity = 'driving';
          c.activityLabel = `Driving ${v.id} to ${c.destination?.label || 'destination'}`;
          v.state = 'driving';
          v.target = c.destination;
          v.targetBuildingId = c.destination?.buildingId ?? null;
          v.intent = 'civilian';
          v.path = buildRoadPath(this.sim, v.pos, { x: c.destination.x, z: c.destination.z }, { lane: 1.5 }) || [];
          v.tripStart = this.sim.t;
          v.tripCount++;
          this.stats.carTrips++;
          this.noteDecision(c, `Entered ${v.id}; driving to ${c.destination.label}`);
          this.sim.logEvent('city', c.id, `${c.name} entered ${v.id} and is driving to ${c.destination.label}`);
        } else { c.mode = 'walk'; }
      }
      return;
    }
    if (c.mode === 'exiting') {
      c.exitTimer -= dt;
      if (c.exitTimer <= 0) {
        c.mode = 'walk';
        if (c.destination?.kind === 'evac') { this.onArrive(c); return; }
        c.activity = c.destination?.kind === 'work' ? 'working' : c.destination?.kind === 'home' ? 'at_home' : 'relaxing';
        c.activityLabel = c.destination?.kind === 'work' ? `At work (${c.destination.label})` : c.destination?.kind === 'home' ? `At home (${c.destination.label})` : `At ${c.destination?.label || 'destination'}`;
        if (c.destination?.buildingId) c.atBuildingId = c.destination.buildingId;
        c.emotion.fear = Math.max(0, c.emotion.fear - 10);
        this.remember(c, `Arrived at ${c.destination?.label || 'destination'}`);
        c.destination = null;
      }
      return;
    }

    // Sleepy / sheltering: wait until the emergency is over.
    const hazardsGlobal = this.activeHazards();
    if (c.activity === 'sheltering') {
      const ev = evacPosFor(this, c);
      const dangerNearEvac = this.activeHazards().some((inc) => Math.hypot(inc.x - ev.x, inc.z - ev.z) < this.hazardRadius(inc) + 6);
      if (!dangerNearEvac) {
        c.shelterTimer = (c.shelterTimer ?? 0) + dt;
        if (c.shelterTimer > 5) { c.shelterTimer = 0; this.endEmergencyFor(c); }
      } else c.shelterTimer = 0;
      // Sheltering citizens talk to each other while waiting.
      if (this.sim.t > c.cooldownTalkAt) this.tryTalk(c);
      return;
    }
    if (c.activity === 'seeking_help') {
      c.seekingHelpTimer += dt;
      return;
    }

    // Emergency helper phases.
    if (c.activity === 'helping' || c.activity === 'alerting') {
      if (c.path.length) this.advanceAlongPath(c, c.baseSpeed * 1.2, dt);
      if (this.sim.t >= (c.activityUntil ?? 0)) {
        const inc = this.activeHazards()[0];
        if (inc) this.evacuate(c, inc, 'helping completed; moving to safety');
        else { c.activity = 'walking'; c.activityLabel = 'Walking'; }
      }
      return;
    }
    if (c.activity === 'curious_watching') {
      if (c.path.length) {
        const arrived = this.advanceAlongPath(c, c.baseSpeed, dt);
        if (arrived) { c.activityLabel = `Watching ${c.awarenessIncidentId || 'incident'} from a safe distance`; c.path = []; }
      } else if (c.pathVersion !== this.sim.roadVersion) {
        c.pathVersion = this.sim.roadVersion;
        c.path = buildRoadPath(this.sim, c.pos, c.destination || c.pos, { lane: 1.8, avoidSet: this.hazardAvoidSet() }) || [];
      }
      if (this.sim.t > c.cooldownTalkAt) this.tryTalk(c);
      // Curious watchers leave if danger moves very close.
      if (haz && haz.distance < 4) this.evacuate(c, haz.incident, 'safe viewpoint became too close to the hazard');
      return;
    }

    // Evacuating / returning / normal walking:
    if (c.path.length) {
      const speed = c.activity === 'evacuating' ? c.baseSpeed * 1.85 : c.baseSpeed * c.profile.speed;
      const arrived = this.advanceAlongPath(c, speed, dt);
      if (c.pathVersion !== this.sim.roadVersion) {
        c.pathVersion = this.sim.roadVersion;
        if (c.destination) {
          c.path = buildRoadPath(this.sim, c.pos, c.destination, { lane: c.activity === 'evacuating' ? 2.0 : 1.8, avoidSet: c.activity === 'evacuating' ? this.hazardAvoidSet() : null }) || c.path;
          this.noteDecision(c, `Route recalculated after a road change (${c.destination.label})`);
        }
      }
      if (arrived) this.onArrive(c);
      return;
    }
    if (c.mode === 'to_car') {
      // arrived at car
    }
    // At a destination or idle: check schedule / conversation.
    if (c.destination && Math.hypot(c.destination.x - c.pos.x, c.destination.z - c.pos.z) < 1.2) {
      this.onArrive(c);
      return;
    }
    if (!hazardsGlobal.length || !haz || haz.distance > this.hazardRadius(haz.incident) + 10) {
      if (this.sim.t >= c.nextScheduleAt) {
        c.scheduleIndex = (c.scheduleIndex + 1) % c.schedule.length;
        const dur = c.schedule[c.scheduleIndex].duration;
        c.nextScheduleAt = this.sim.t + dur;
        const dest = this.nextDestination(c);
        this.startActivity(c, dest);
        return;
      }
      if (this.sim.t > c.cooldownTalkAt) this.tryTalk(c);
    } else if (c.personality !== 'routine' && c.personality !== 'curious' && c.activity !== 'evacuating') {
      // A hazard appeared and awareness check missed it (e.g. inside a vehicle); stay put.
    }
  }

  onArrive(c) {
    if (c.mode === 'to_car') {
      const v = this.vehicleById.get(c.vehicleId);
      if (v && v.state === 'parked') {
        c.mode = 'entering';
        c.enterTimer = 0.8;
        c.activityLabel = `Entering ${v.id}`;
        c.pos.x = v.pos.x; c.pos.z = v.pos.z;
        c.path = [];
        this.noteDecision(c, `Arrived at ${v.id}; entering vehicle`);
        return;
      }
      c.mode = 'walk';
    }
    if (c.activity === 'evacuating') {
      const ev = this.evacById.get(c.evacTargetId);
      c.activity = 'sheltering';
      c.activityLabel = `Sheltering at ${ev ? ev.name : 'evacuation point'}`;
      c.path = [];
      c.destination = null;
      c.atBuildingId = null;
      c.urgency = 0.3;
      this.remember(c, `Reached ${ev ? ev.name : 'the evacuation point'} safely`);
      return;
    }
    if (c.activity === 'returning' || c.destination) {
      const dest = c.destination;
      c.path = [];
      if (dest?.kind === 'park') {
        c.activity = 'relaxing'; c.activityLabel = `Relaxing at ${dest.label}`;
        c.atBuildingId = null;
      } else {
        c.activity = dest?.kind === 'work' ? 'working' : dest?.kind === 'home' ? 'at_home' : 'relaxing';
        c.activityLabel = dest?.kind === 'work' ? `At work (${dest.label})` : dest?.kind === 'home' ? `At home (${dest.label})` : `At ${dest?.label || 'a shop'}`;
        if (dest?.buildingId) c.atBuildingId = dest.buildingId;
      }
      c.destination = null;
      this.remember(c, `Arrived at ${dest?.label || 'destination'}`);
      // If warned previously while routine, evacuate now.
      const hz = this.nearestHazard(c.pos);
      if (hz && hz.distance < 12 && c.personality !== 'routine') this.evacuate(c, hz.incident, 'hazard near destination');
    }
  }

  tryTalk(c) {
    if (c.activity === 'seeking_help' || c.mode !== 'walk' || c.path.length > 0) return;
    if (this.citizens.filter((x) => x.activity === 'talking').length >= 10) { c.cooldownTalkAt = this.sim.t + this.rng.range(4, 8); return; }
    // Find a nearby citizen that is free to talk.
    let partner = null, bestD = 2.6;
    for (const o of this.citizens) {
      if (o.id === c.id || o.mode !== 'walk' || o.activity === 'seeking_help' || o.activity === 'evacuating') continue;
      if (o.activity === 'talking' && o.speech) { partner = o; break; }
      const d = Math.hypot(o.pos.x - c.pos.x, o.pos.z - c.pos.z);
      if (d < bestD) { bestD = d; partner = o; }
    }
    const wantTalk = c.personality === 'social' || c.personality === 'anxious' || c.personality === 'helpful' || this.rng.float() < 0.35;
    if (!wantTalk) { c.cooldownTalkAt = this.sim.t + this.rng.range(5, 10); return; }
    if (partner && Math.hypot(partner.pos.x - c.pos.x, partner.pos.z - c.pos.z) <= 3.2) {
      const haz = this.nearestHazard(c.pos);
      const topic = haz ? (haz.distance < 12 ? 'incident' : 'alert') : 'greeting';
      c.activity = c.activity === 'sheltering' ? 'sheltering' : 'talking';
      if (c.activity === 'talking') c.activityLabel = `Talking with ${partner.name}`;
      this.startConversation(c, partner, topic, haz ? 2 : 1);
    } else {
      c.cooldownTalkAt = this.sim.t + this.rng.range(6, 12);
    }
  }

  // ---------------------------------------------------------------- vehicles
  updateVehicle(v, dt) {
    switch (v.state) {
      case 'parked': {
        v.speed = 0;
        const driver = this.citizenById.get(v.driverId);
        if (driver && driver.mode === 'walk' && !driver.vehicleId) driver.vehicleId = v.id;
        break;
      }
      case 'driving': {
        const driver = this.citizenById.get(v.driverId);
        // Close enough to the destination: park and exit.
        if (v.target && Math.hypot(v.target.x - v.pos.x, v.target.z - v.pos.z) < (v.intent === 'evacuating' ? 5.5 : 2.8)) {
          this.arriveVehicle(v, driver);
          break;
        }
        // Signal handling at upcoming junctions.
        const next = v.path[0];
        v.waitSignal = false;
        if (next) {
          for (const n of this.layout.intersections) {
            const d = Math.hypot(next.x - n.x, next.z - n.z);
            if (d < 3.0) {
              // Use the car's heading (road axis), not the tiny final approach vector.
              const axis = Math.abs(Math.sin(v.heading)) >= Math.abs(Math.cos(v.heading)) ? 'ew' : 'ns';
              const phase = Math.floor(this.sim.t / 6) % 2; // 0: EW green, 1: NS green
              const green = (axis === 'ew' && phase === 0) || (axis === 'ns' && phase === 1);
              if (!green) v.waitSignal = true;
              break;
            }
          }
        }
        // Hazard ahead: reroute for cautious drivers or when the hazard blocks the road.
        const hz = this.nearestHazard(v.pos);
        if (hz && hz.distance < 5) {
          if ((driver && driver.personality !== 'routine') || v.intent === 'evacuating') {
            if (!v.hazardReplanAt || this.sim.t - v.hazardReplanAt > 2) {
              v.hazardReplanAt = this.sim.t;
              const avoid = this.hazardAvoidSet();
              const reroute = buildRoadPath(this.sim, v.pos, v.target, { lane: 1.5, avoidSet: avoid });
              if (reroute) { v.path = reroute; if (driver) this.noteDecision(driver, `Driver of ${v.id}: rerouting around the hazard area`); }
            }
            v.speed = Math.min(v.maxSpeed, v.speed + 2 * dt);
          } else if (!(v.hazardHoldUntil > this.sim.t)) {
            v.hazardHoldUntil = this.sim.t + 2.5; // wait briefly, then reroute/continue
          }
        }
        // Yield to emergency vehicles that are actually driving nearby.
        let yieldEmergency = false;
        for (const a of this.sim.agents) {
          if (!a.vehicle || a.failed || a.silent) continue;
          if (a.state !== 'en_route' && a.state !== 'returning') continue;
          if (Math.hypot(a.pos.x - v.pos.x, a.pos.z - v.pos.z) < 5.5) { yieldEmergency = true; break; }
        }
        // Yield to pedestrians ahead.
        let yieldPed = false;
        const hx = Math.sin(v.heading), hzn = Math.cos(v.heading);
        for (const c of this.citizens) {
          if (c.mode === 'driving' || c.id === v.driverId) continue;
          const dx = c.pos.x - v.pos.x, dz = c.pos.z - v.pos.z;
          const ahead = dx * hx + dz * hzn;
          const side = Math.abs(dx * hzn - dz * hx);
          if (ahead > 0.4 && ahead < 2.8 && side < 1.1) { yieldPed = true; break; }
        }
        // Keep distance from the car ahead.
        let carAhead = false;
        for (const o of this.vehicles) {
          if (o === v || o.state !== 'driving') continue;
          const dx = o.pos.x - v.pos.x, dz = o.pos.z - v.pos.z;
          const ahead = dx * hx + dz * hzn;
          const side = Math.abs(dx * hzn - dz * hx);
          const sameDir = Math.cos(o.heading - v.heading) > 0.4;
          if (sameDir && ahead > 0 && ahead < 4.0 && side < 1.2) { carAhead = true; break; }
        }
        // Break jams: after 2.5 s nearly stopped (not at a red light or for an emergency) creep forward.
        // The bypass stays active until the car has moved 4 units, so it cannot oscillate.
        if (v.jamStart && Math.hypot(v.pos.x - v.jamStart.x, v.pos.z - v.jamStart.z) > 4) { v.stuckTimer = 0; v.jamStart = null; }
        if (v.speed < 0.6) v.stuckTimer = (v.stuckTimer || 0) + dt; else v.stuckTimer = Math.max(0, (v.stuckTimer || 0) - dt * 2);
        const creep = (v.stuckTimer || 0) > 2.5;
        if (creep && !v.jamStart) v.jamStart = { x: v.pos.x, z: v.pos.z };
        const hazardHold = (v.hazardHoldUntil || 0) > this.sim.t;
        const mustStop = v.waitSignal || yieldEmergency || hazardHold || (!creep && (yieldPed || carAhead));
        if (mustStop) {
          v.speed = Math.max(0, v.speed - 9 * dt);
          v.yieldTimer = 0.2;
          if (yieldEmergency) v.yielding = true; else v.yielding = false;
        } else {
          v.yielding = false;
          v.speed = Math.min(v.maxSpeed, v.speed + 3.4 * dt);
        }
        // Road block: if the next waypoint lies on a blocked edge, replan.
        if (this.sim.blocked.size) {
          let blockedNear = false;
          for (const e of this.sim.edges) {
            if (!this.sim.blocked.has(e.id)) continue;
            const a = NODES[e.a], b = NODES[e.b];
            if (distPointSegment(v.pos, a, b) < 2.2) { blockedNear = true; break; }
          }
          if (blockedNear && v.target && !(v.blockedReplanAt > this.sim.t - 3)) {
            v.blockedReplanAt = this.sim.t;
            const reroute = buildRoadPath(this.sim, v.pos, v.target, { lane: 1.5 });
            if (reroute) {
              v.path = reroute;
              if (driver) this.noteDecision(driver, `Driver of ${v.id}: road blocked, taking another street`);
              this.sim.logEvent('city', v.id, `Driver ${driver ? driver.name : ''} rerouted around a blocked road`);
            } else if (!hazardHold) { v.hazardHoldUntil = this.sim.t + 2; }
          }
        }
        if (v.speed > 0.05) {
          const arrived = this.advanceAlongPath(v, v.speed, dt);
          // Update driver's activity label with live state.
          if (driver) {
            if (v.yielding) driver.activityLabel = `Yielding to an emergency vehicle (${v.id})`;
            else if (v.yieldTimer > 0) driver.activityLabel = `Waiting in traffic (${v.id})`;
            else driver.activityLabel = `Driving ${v.id} to ${driver.destination?.label || 'destination'}`;
            driver.activity = driver.activity === 'evacuating' ? 'evacuating' : 'driving';
            driver.pos.x = v.pos.x; driver.pos.z = v.pos.z; driver.heading = v.heading;
          }
          if (arrived) this.arriveVehicle(v, driver);
        }
        if (v.yieldTimer > 0) v.yieldTimer -= dt;
        break;
      }
      default: break;
    }
  }
  arriveVehicle(v, driver) {
    v.state = 'parked';
    v.speed = 0;
    v.path = [];
    v.parkedAt = v.targetBuildingId;
    this.stats.carTripsCompleted++;
    if (driver) {
      driver.mode = 'exiting';
      driver.exitTimer = 0.9;
      driver.activityLabel = `Exiting ${v.id}`;
      driver.pos.x = v.pos.x + 1.2; driver.pos.z = v.pos.z + 0.8;
      this.noteDecision(driver, `Parked ${v.id} near ${v.destination?.label || 'destination'}; leaving vehicle`);
      this.sim.logEvent('city', driver.id, `${driver.name} arrived in ${v.id} at ${driver.destination?.label || 'destination'}`);
    }
    v.target = null;
  }

  // ---------------------------------------------------------------- rescue interaction
  updateRescues(dt) {
    const rescueWorkers = this.sim.agents.filter((a) => !a.failed && !a.silent && a.state === 'working' && a.taskId);
    for (const c of this.citizens) {
      if (c.activity !== 'seeking_help') continue;
      const inc = this.sim.incidents.find((i) => i.id === c.rescueIncidentId);
      if (!inc || inc.status === 'completed') {
        c.activity = 'evacuating';
        this.evacuate(c, null, 'incident resolved');
        continue;
      }
      const worker = rescueWorkers.find((a) => a.taskId === inc.id && (a.role === 'rescue' || a.role === 'medical') && Math.hypot(a.pos.x - c.pos.x, a.pos.z - c.pos.z) < 45);
      if (worker) {
        c.seekingHelpTimer += dt;
        if (c.seekingHelpTimer > 1.4) {
          this.stats.rescued++;
          c.rescuedAt = this.sim.t;
          this.remember(c, `Rescued by ${worker.name} at ${inc.siteName}`);
          this.say(c, 'Thank you! I can walk to the evacuation point.', 3.2);
          this.noteDecision(c, `Rescued by ${worker.name}; evacuating now`, 'memory');
          this.cityMessage({ from: worker.id, to: 'C-1', type: 'status', priority: 'high', incidentId: inc.id, text: `Civilian ${c.id} (${c.name}) located and evacuated from ${inc.siteName}.`, delay: 0.2 });
          this.sim.logEvent('city', c.id, `${c.name} rescued by ${worker.name} at ${inc.siteName}`);
          this.evacuate(c, inc, 'rescued by emergency services', true);
        }
      }
    }
  }

  // ---------------------------------------------------------------- step
  step(dt) {
    this.t = this.sim.t;
    this.wind.angle = 0.7 + Math.sin(this.t * 0.05) * 0.25;
    // Coordinator receives citizen alerts and broadcasts warnings for new incidents.
    for (const inc of this.sim.incidents) {
      if (inc.status === 'completed' || this.processedIncidents.has(inc.id)) continue;
      this.processedIncidents.add(inc.id);
      // Coordinator broadcast warning after a short delay.
      const delay = inc.severity >= 3 ? 0.6 : 1.1;
      this.cityMessage({ from: 'C-1', to: 'citizens', type: 'warning', priority: inc.severity >= 3 ? 'critical' : 'high', incidentId: inc.id, text: `Emergency ${inc.id} (${inc.type}) at ${inc.siteName}. Avoid the area and move to the nearest evacuation point.`, delay });
    }
    // Deliver city messages and trigger acknowledgements / citizen warnings.
    for (const m of this.messages) {
      if (m.status === 'sending' && this.t >= m.deliverAt) {
        m.status = 'delivered';
        if (m.type === 'alert' || m.type === 'request') {
          m.ackAt = Math.round((this.t + 0.5) * 100) / 100;
          m.ackBy = 'C-1';
        }
        if (m.type === 'warning') {
          this.stats.warnings++;
          this.warnedIncidents.add(m.incidentId);
          const inc = this.sim.incidents.find((i) => i.id === m.incidentId);
          for (const c of this.citizens) {
            if (!inc) continue;
            const d = Math.hypot(c.pos.x - inc.x, c.pos.z - inc.z);
            if (d < 24 && !['sheltering', 'seeking_help', 'evacuating'].includes(c.activity)) {
              c.warnedAt = this.t;
              c.awareOf = inc.id;
              if (c.personality === 'routine' && d < 17) {
                this.noteDecision(c, `Heard coordinator warning for ${inc.id}; leaving the schedule`, 'memory');
                this.evacuate(c, inc, 'coordinator evacuation warning');
              } else if (c.personality === 'cautious' && d < 24) {
                this.evacuate(c, inc, 'coordinator warning');
              } else if (c.mode === 'driving' && c.vehicleId) {
                const v = this.vehicleById.get(c.vehicleId);
                if (v && v.state === 'driving' && v.target) {
                  const ev = this.nearestEvac(v.pos, inc);
                  v.target = { x: ev.x, z: ev.z }; v.targetBuildingId = null;
                  c.destination = { x: ev.x, z: ev.z, kind: 'evac', label: ev.name, buildingId: null };
                  c.evacTargetId = ev.id; c.activity = 'evacuating'; c.activityLabel = `Evacuating by car to ${ev.name}`;
                  v.intent = 'evacuating';
                  v.path = buildRoadPath(this.sim, v.pos, v.target, { lane: 1.5, avoidSet: this.hazardAvoidSet() }) || [];
                  this.noteDecision(c, `Coordinator warning: driving ${v.id} to ${ev.name}`, 'memory');
                }
              }
            }
          }
          this.sim.logEvent('alert', 'C-1', `Broadcast warning for ${m.incidentId}: avoid ${this.incidentSiteName(m.incidentId)} and move to the nearest evacuation point`);
        }
      }
      if (m.ackAt != null && m.status === 'delivered' && !m.ackComplete && this.t >= m.ackAt) {
        m.ackComplete = true;
        const src = m.from === 'C-1' ? null : this.citizenById.get(m.from);
        this.cityMessage({ from: 'C-1', to: m.from, type: 'response', priority: m.priority, incidentId: m.incidentId, text: m.type === 'request' ? `Help is on the way to ${this.incidentSiteName(m.incidentId)}. Stay where you are if it is safe.` : `Report received${src ? ` from ${src.name}` : ''}. Units are responding to ${m.incidentId}.`, delay: 0.2 });
      }
    }
    // Rescues first (so trapped citizens are released by working agents).
    this.updateRescues(dt);
    // Citizens.
    for (const c of this.citizens) this.updateCitizen(c, dt);
    // Vehicles.
    for (const v of this.vehicles) this.updateVehicle(v, dt);
    // Remove expired conversational state.
    for (const c of this.citizens) if (c.activity === 'talking' && !c.speech) { c.activity = 'idle'; c.activityLabel = 'Looking around'; }
  }

  incidentSiteName(id) {
    const inc = this.sim.incidents.find((i) => i.id === id);
    return inc ? inc.siteName : id;
  }

  // ---------------------------------------------------------------- reporting
  computeStats() {
    const byActivity = {};
    for (const c of this.citizens) byActivity[c.activity] = (byActivity[c.activity] || 0) + 1;
    const byPersonality = {};
    for (const c of this.citizens) byPersonality[c.personality] = (byPersonality[c.personality] || 0) + 1;
    const vehicleStates = {};
    for (const v of this.vehicles) vehicleStates[v.state] = (vehicleStates[v.state] || 0) + 1;
    const hazards = this.activeHazards();
    let inHazard = 0, avgFear = 0;
    for (const c of this.citizens) {
      avgFear += c.emotion.fear;
      if (hazards.some((inc) => Math.hypot(inc.x - c.pos.x, inc.z - c.pos.z) < this.hazardRadius(inc))) inHazard++;
    }
    return {
      t: Math.round(this.t * 10) / 10,
      population: this.citizens.length,
      citizens: this.citizens.length,
      buildings: this.layout.buildings.length,
      districts: this.layout.districts.length,
      vehicles: this.vehicles.length,
      conversationsActive: this.citizens.filter((c) => c.activity === 'talking').length,
      conversationsStarted: this.stats.conversations,
      alerts: this.stats.alerts,
      warnings: this.stats.warnings,
      rescued: this.stats.rescued,
      evacuations: this.stats.evacuations,
      resettled: this.stats.resettled,
      carTrips: this.stats.carTrips,
      carTripsCompleted: this.stats.carTripsCompleted,
      byActivity, byPersonality, vehicleStates,
      inHazard,
      avgFear: Math.round((avgFear / Math.max(1, this.citizens.length)) * 10) / 10,
      wind: { ...this.wind },
    };
  }
}

const INCIDENT_WORD = { fire: 'fire', rescue: 'collapse', medical: 'medical emergency' };
function rngLine(rng, arr) { return arr[Math.floor(rng.float() * arr.length)]; }
function evacPosFor(city, c) { return city.evacById.get(c.evacTargetId) || c.pos; }
