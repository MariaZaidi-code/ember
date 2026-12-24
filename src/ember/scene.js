// EMBER 3D city view. Renders the real simulation state (src/sim/engine.js):
// agents, fires/incidents, blocked roads, the supply truck, messages and crew effects.
import * as THREE from 'three';
import { FACILITIES, NODES } from '../sim/config.js';
import { truncate } from './logic.js';

export const SCALE = 0.75;
export const toWorld = (x, z) => ({ x: (x - 50) * SCALE, z: (z - 50) * SCALE });

const ROAD_WORLD = [-30, -15, 0, 15, 30];

function pick(arr, rnd = Math.random) { return arr[rnd() * arr.length | 0]; }
function R(a, b, rnd = Math.random) { return a + rnd() * (b - a); }
function mulberry(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const INCIDENT_STYLE = {
  fire: { color: '#ff8068', short: 'FIRE', ring: 0xff5a36 },
  rescue: { color: '#ffd166', short: 'COLLAPSE', ring: 0xffc36b },
  medical: { color: '#7fe3f0', short: 'CASUALTY', ring: 0x5ce1ed },
};

export class EmberScene {
  constructor(container) {
    this.container = container;
    this.rnd = mulberry(20241224);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x6f86a3);
    this.scene.fog = new THREE.Fog(0x8d93a6, 70, 170);
    this.camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.5, 300);
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.labels = true;
    this.yaw = 0.7; this.pitch = 0.8;
    this.zoomD = innerWidth < 700 ? 100 : 75;
    this.followId = null;
    this.selected = null;

    this.agentViews = new Map();
    this.incidentViews = new Map();
    this.barriers = new Map();
    this.crews = new Map();
    this.beams = [];
    this.bubbles = [];
    this.selectable = [];
    this.tops = [];
    this.facilityLabels = [];

    this.buildEnvironment();
    this.bindInput();
    this.supplyTruck = this.makeSupplyTruck();
    this.selectionRing = this.makeSelectionRing();
  }

  // ------------------------------------------------------------------ materials
  mat(color, opts = {}) { return new THREE.MeshLambertMaterial({ color, ...opts }); }
  mesh(geo, material, x, y, z, parent = this.scene) {
    const o = new THREE.Mesh(geo, material);
    o.position.set(x, y, z);
    o.castShadow = true; o.receiveShadow = true;
    parent.add(o);
    return o;
  }
  box(x, y, z, w, h, d, material, parent = this.scene) {
    return this.mesh(new THREE.BoxGeometry(w, h, d), material, x, y, z, parent);
  }

  label(text, color, w = 6) {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 80;
    const tex = new THREE.CanvasTexture(c);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
    s.scale.set(w, w * 0.156, 1);
    s.userData.label = { canvas: c, tex, text: null, color: null };
    this.drawLabel(s, text, color);
    return s;
  }
  drawLabel(sprite, text, color) {
    const info = sprite.userData.label;
    if (!info) return;
    if (info.text === text && info.color === color) return;
    info.text = text; info.color = color;
    const a = info.canvas.getContext('2d');
    a.clearRect(0, 0, 512, 80);
    a.fillStyle = '#071521dd';
    a.fillRect(0, 0, 512, 80);
    a.fillStyle = color;
    a.font = 'bold 36px Arial';
    a.textAlign = 'center';
    a.fillText(String(text), 256, 53);
    info.tex.needsUpdate = true;
  }

  // ------------------------------------------------------------------ environment
  buildEnvironment() {
    const rnd = this.rnd;
    const mesh = this.mesh.bind(this), box = this.box.bind(this), mat = this.mat.bind(this);
    box(0, -0.6, 0, 160, 1, 160, mat(0x3b3f44));
    const walk = mat(0x9a9790), lawn = mat(0x4f7a45), paint = mat(0xe8e4d4), yellow = mat(0xe3b53c);
    const roads = ROAD_WORLD;
    for (const r of roads) {
      for (let s = -44; s <= 44; s += 3) {
        if (roads.some((q) => Math.abs(q - s) < 3)) continue;
        box(r, -0.09, s, 0.14, 0.02, 1.5, yellow);
        box(s, -0.09, r, 1.5, 0.02, 0.14, yellow);
      }
      for (const q of roads) for (let i = -1.5; i <= 1.5; i += 0.6) {
        box(r + i, -0.08, q + 3, 0.3, 0.02, 1, paint);
        box(r + 3, -0.08, q + i, 1, 0.02, 0.3, paint);
      }
    }
    const facade = (wall, glass) => {
      const make = (lit) => {
        const c = document.createElement('canvas'); c.width = c.height = 128;
        const a = c.getContext('2d');
        a.fillStyle = lit ? '#000' : wall; a.fillRect(0, 0, 128, 128);
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
          const on = (x * 7 + y * 5 + wall.charCodeAt(2)) % 6 < 2;
          a.fillStyle = lit ? (on ? '#ffd58a' : '#000') : glass;
          a.fillRect(x * 32 + 7, y * 32 + 6, 18, 21);
        }
        const t = new THREE.CanvasTexture(c);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        return t;
      };
      return mat(0xffffff, { map: make(false), emissiveMap: make(true), emissive: 0x99805a });
    };
    const faces = [
      ['#a4553f', '#26384a'], ['#c9b79c', '#34495c'], ['#7d8790', '#1d3347'],
      ['#4a6b82', '#8fc3d9'], ['#d6d2c8', '#3f5566'], ['#6b5d55', '#22303c'],
    ].map((f) => facade(...f));
    const roof = mat(0x4a4d52), unit = mat(0x8b9096);
    const building = (x, z, w, d, h, i) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      const uv = geo.attributes.uv;
      for (let k = 0; k < uv.count; k++) {
        const f = k / 4 | 0;
        uv.setXY(k, uv.getX(k) * (f < 2 ? d : w) / 4, uv.getY(k) * h / 4);
      }
      const m = faces[i % 6];
      const body = mesh(geo, [m, m, roof, roof, m, m], x, h / 2, z);
      box(x, h + 0.12, z, w + 0.2, 0.25, d + 0.2, roof);
      box(x + R(-0.6, 0.6, rnd), h + 0.55, z + R(-0.6, 0.6, rnd), w * 0.3, 0.65, d * 0.3, unit);
      if (h > 13) mesh(new THREE.CylinderGeometry(0.05, 0.05, 3, 6), unit, x, h + 2, z);
      else if (i % 3 === 0) mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.9, 10), mat(0x7a5a40), x + w * 0.25, h + 0.7, z - d * 0.25);
      this.tops.push({ x, z, h, mesh: body });
    };
    const trunk = mat(0x6b4e37), leaves = [0x3f7d45, 0x5a8f3c, 0x2f6b4f].map((c) => mat(c));
    const tree = (x, z) => {
      mesh(new THREE.CylinderGeometry(0.1, 0.14, 0.9, 6), trunk, x, 0.55, z);
      mesh(new THREE.IcosahedronGeometry(R(0.55, 0.8, rnd), 1), pick(leaves, rnd), x, 1.45, z);
    };
    const centers = [-37.5, -22.5, -7.5, 7.5, 22.5, 37.5];
    let n = 0;
    for (const bx of centers) for (const bz of centers) {
      box(bx, 0, bz, 10, 0.3, 10, walk);
      if ((bx === -7.5 && bz === 22.5) || (bx === 22.5 && bz === -7.5)) {
        box(bx, 0.17, bz, 9, 0.1, 9, lawn);
        for (let i = 0; i < 14; i++) tree(bx + R(-4, 4, rnd), bz + R(-4, 4, rnd));
        continue;
      }
      const down = Math.hypot(bx, bz) < 16;
      for (const ox of [-2.3, 2.3]) for (const oz of [-2.3, 2.3]) {
        building(bx + ox, bz + oz, R(3.2, 3.9, rnd), R(3.2, 3.9, rnd), down ? R(9, 18, rnd) : R(3, 8, rnd), n++);
      }
      for (let i = -4; i <= 4; i += 4) { tree(bx + i, bz + 4.7); tree(bx + i, bz - 4.7); }
    }
    for (let i = 0; i < 110; i++) {
      const a = i / 110 * Math.PI * 2, r = R(62, 76, rnd), h = R(5, 20, rnd);
      box(Math.cos(a) * r, h / 2, Math.sin(a) * r, R(3, 6, rnd), h, R(3, 6, rnd), faces[i % 6]);
    }
    const pole = mat(0x2c3238), bulb = new THREE.MeshBasicMaterial({ color: 0xffdf9e });
    for (const x of roads) for (const z of roads) {
      box(x + 2.7, 1.4, z + 2.7, 0.12, 2.8, 0.12, pole);
      box(x + 2.5, 2.8, z + 2.7, 0.6, 0.14, 0.25, bulb);
    }
    // Facility labels use the real engine facility positions.
    for (const f of FACILITIES) {
      const w = toWorld(f.x, f.z);
      const text = { COMMAND: 'EMERGENCY HQ', FIRESTATION: 'FIRE STATION', LOGISTICS: 'SUPPLY DEPOT', MEDDEPOT: 'MEDICAL STORE', HYD1: 'HYDRANT W', HYD2: 'HYDRANT E' }[f.id] || f.name;
      const color = f.kind === 'hydrant' ? '#7fe3f0' : f.kind === 'command' ? '#aabaff' : '#ffd166';
      const s = this.label(text, color, 4.2);
      s.position.set(w.x, 19, w.z);
      this.scene.add(s);
      this.facilityLabels.push(s);
    }

    this.light = new THREE.HemisphereLight(0xbfd4ff, 0x3a3438, 0.75);
    this.scene.add(this.light);
    const sun = new THREE.DirectionalLight(0xffc690, 1.05);
    sun.position.set(-40, 45, 25);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -55, right: 55, top: 55, bottom: -55, far: 140 });
    this.scene.add(sun);

    this.buildCitizens();
    this.buildCrewAssets();
  }

  siteTop(x, z) {
    const w = toWorld(x, z);
    let best = this.tops[0], bestD = Infinity;
    for (const top of this.tops) {
      const d = Math.hypot(top.x - w.x, top.z - w.z);
      if (d < bestD) { bestD = d; best = top; }
    }
    return best;
  }

  // ------------------------------------------------------------------ ambient citizens
  man(col, hat) {
    const g = new THREE.Group();
    this.scene.add(g);
    this.box(0, 0.8, 0, 0.45, 0.7, 0.3, this.mat(col), g);
    this.mesh(new THREE.SphereGeometry(0.21, 8, 6), this.mat(0xe3b995), 0, 1.35, 0, g);
    if (hat) this.mesh(new THREE.SphereGeometry(0.24, 8, 5, 0, 7, 0, 1.5), this.mat(hat), 0, 1.42, 0, g);
    g.legs = [-0.12, 0.12].map((x) => this.box(x, 0.23, 0, 0.15, 0.46, 0.18, this.mat(0x26303c), g));
    return g;
  }
  buildCitizens() {
    const rnd = this.rnd;
    this.citizens = [...Array(55)].map((_, i) => {
      const ew = i % 4 < 2;
      const road = ROAD_WORLD[i % 5];
      const s = rnd() * 76 - 38;
      const lane = road + (i % 3 ? 2.2 : 0.9) * (i % 2 ? 1 : -1);
      return {
        g: this.man([0x3d6ea8, 0x8a4f9e, 0xd9a441, 0x4f8a5b, 0xddd6c8][i % 5]),
        road, s, d: i % 2 ? 1 : -1, v: 1 + rnd(), ew, laneOffset: lane - road,
        x: ew ? s : lane, z: ew ? lane : s,
      };
    });
  }
  buildCrewAssets() {
    this.dropGeo = new THREE.SphereGeometry(0.14, 5, 4);
    this.waterMat = new THREE.MeshBasicMaterial({ color: 0x8fd8ff });
    this.foamMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  }
  crew(id) {
    if (!this.crews.has(id)) {
      this.crews.set(id, [0, 1].map((n) => {
        const g = this.man(0xc9a227, 0xd32f27);
        this.box(0.3, 0.8, 0.15, 0.2, 0.55, 0.2, this.mat(n ? 0xd32f27 : 0x333333), g);
        g.drops = [...Array(14)].map(() => this.mesh(this.dropGeo, n ? this.foamMat : this.waterMat, 0, 0, 0));
        g.visible = false;
        return g;
      }));
    }
    return this.crews.get(id);
  }
  clearCrews() {
    for (const list of this.crews.values()) {
      for (const m of list) {
        this.scene.remove(m);
        for (const d of m.drops) this.scene.remove(d);
      }
    }
    this.crews.clear();
  }

  // ------------------------------------------------------------------ agent visuals
  makeAgent(agent) {
    if (agent.role === 'firefighter') return this.makeFireTruck(agent);
    const palette = {
      coordinator: { body: 0xffd166, hat: 0x1e293b },
      rescue: { body: 0x2fc97e, hat: 0xf2c230 },
      medical: { body: 0xf2f6fb, hat: 0xd13c3c },
    }[agent.role] || { body: 0x5ce1ed, hat: 0x22303c };
    const g = new THREE.Group();
    const mesh = this.mesh.bind(this), box = this.box.bind(this), mat = this.mat.bind(this);
    mesh(new THREE.CylinderGeometry(0.3, 0.36, 0.9, 8), mat(palette.body), 0, 1.15, 0, g);
    mesh(new THREE.SphereGeometry(0.28, 10, 8), mat(0xe3b995), 0, 1.88, 0, g);
    mesh(new THREE.SphereGeometry(0.31, 10, 6, 0, 7, 0, 1.5), mat(palette.hat), 0, 1.95, 0, g);
    const limb = (x, y, c) => {
      const p = new THREE.Group();
      p.position.set(x, y, 0);
      g.add(p);
      box(0, -0.35, 0, 0.17, 0.75, 0.17, mat(c), p);
      return p;
    };
    const legs = [limb(-0.16, 0.75, 0x26303c), limb(0.16, 0.75, 0x26303c)];
    const arms = [limb(-0.43, 1.5, palette.body), limb(0.43, 1.5, palette.body)];
    const name = this.label(agent.id, roleColorCss(agent.role), 2.8);
    name.position.y = 2.8;
    g.add(name);
    const v = { g, legs, arms, name, kind: agent.role, offlineLabel: null, say: null, until: 0 };
    g.traverse((o) => { o.userData.pick = { type: 'agent', id: agent.id }; });
    this.scene.add(g);
    this.agentViews.set(agent.id, v);
    return v;
  }
  makeFireTruck(agent) {
    const g = new THREE.Group();
    this.scene.add(g);
    const red = this.mat(0xd32f27), k = this.mat(0x15181c), w = this.mat(0xeeeeee), gl = this.mat(0x9fd6e8);
    this.box(0, 0.95, -0.45, 1.5, 1.1, 2.7, red, g);
    this.box(0, 1.15, 1.45, 1.5, 1.5, 1.1, red, g);
    this.box(0, 1.55, 2.01, 1.3, 0.55, 0.04, gl, g);
    this.box(0, 0.9, -0.45, 1.54, 0.18, 2.7, w, g);
    for (const x of [-0.35, 0.35]) this.box(x, 1.75, -0.45, 0.1, 0.1, 2.8, w, g);
    for (let z = -1.7; z < 1; z += 0.4) this.box(0, 1.75, z, 0.7, 0.07, 0.08, w, g);
    for (const x of [-0.75, 0.75]) for (const z of [-1.3, -0.4, 1.4]) {
      const c = this.mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.25, 12), k, x, 0.4, z, g);
      c.rotation.z = Math.PI / 2;
    }
    const lamp = this.box(0, 2.02, 1.45, 1, 0.2, 0.3, new THREE.MeshBasicMaterial({ color: 0xff2222 }), g);
    const name = this.label(agent.id, '#ff8d7c', 2.8);
    name.position.y = 3;
    g.add(name);
    const v = { g, name, lamp, truck: true, kind: 'firefighter', offlineLabel: null, say: null, until: 0 };
    g.traverse((o) => { o.userData.pick = { type: 'agent', id: agent.id }; });
    this.agentViews.set(agent.id, v);
    return v;
  }

  makeSupplyTruck() {
    const g = new THREE.Group();
    this.scene.add(g);
    const white = this.mat(0xe9eef5), blue = this.mat(0x2f6fed), dark = this.mat(0x15181c), gl = this.mat(0x9fd6e8);
    this.box(0, 1.05, -0.35, 1.6, 1.3, 2.8, white, g);
    this.box(0, 1.25, 1.5, 1.5, 1.5, 1.1, blue, g);
    this.box(0, 1.65, 2.06, 1.3, 0.5, 0.04, gl, g);
    for (const x of [-0.78, 0.78]) for (const z of [-1.3, 1.4]) {
      const c = this.mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.24, 12), dark, x, 0.38, z, g);
      c.rotation.z = Math.PI / 2;
    }
    const name = this.label('SUPPLY', '#bcd4ff', 3);
    name.position.y = 2.9;
    g.add(name);
    g.userData.supply = true;
    return { g, name };
  }

  makeSelectionRing() {
    const geo = new THREE.RingGeometry(1.5, 1.9, 32);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x5ce1ed, side: THREE.DoubleSide, transparent: true, opacity: 0.9 }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.35;
    mesh.visible = false;
    this.scene.add(mesh);
    return mesh;
  }

  setSelected(type, id) {
    this.selected = type ? { type, id } : null;
  }
  setLabels(flag) {
    this.labels = flag;
    for (const v of this.agentViews.values()) {
      v.name.visible = flag;
      if (v.offlineLabel) v.offlineLabel.visible = flag;
      if (v.say) v.say.visible = flag;
    }
    for (const iv of this.incidentViews.values()) iv.label.visible = flag;
    for (const s of this.facilityLabels) s.visible = flag;
  }
  setFollow(id) { this.followId = id; }
  resetView() { this.yaw = 0.7; this.pitch = 0.8; this.zoomD = innerWidth < 700 ? 100 : 75; this.followId = null; }

  // ------------------------------------------------------------------ incidents
  makeIncident(inc) {
    const top = this.siteTop(inc.x, inc.z);
    const style = INCIDENT_STYLE[inc.type] || INCIDENT_STYLE.fire;
    const g = new THREE.Group();
    g.position.set(top.x, top.h, top.z);
    this.scene.add(g);
    const iv = { g, top, label: null, cones: [], beacons: [], ring: null, type: inc.type, id: inc.id };
    // Base ring marks the affected building.
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(2.4, 2.9, 28),
      new THREE.MeshBasicMaterial({ color: style.ring, side: THREE.DoubleSide, transparent: true, opacity: 0.85 }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.35;
    g.add(ring);
    iv.ring = ring;
    if (inc.type === 'fire') {
      for (let k = 0; k < 7; k++) {
        const cone = this.mesh(
          new THREE.ConeGeometry(0.5, 1.6 + (k % 3) * 0.5, 7),
          new THREE.MeshBasicMaterial({ color: [0xff3d12, 0xff8a18, 0xffd34a][k % 3] }),
          Math.cos(k * 2.4) * 1.1, 1, Math.sin(k * 2.4) * 1.1, g,
        );
        iv.cones.push(cone);
      }
    } else {
      // Collapse / casualty marker: pulsing beacon column in the incident colour.
      const beacon = this.mesh(new THREE.CylinderGeometry(0.35, 0.9, 5, 10, 1, true), new THREE.MeshBasicMaterial({ color: style.ring, transparent: true, opacity: 0.55 }), 0, 2.5, 0, g);
      iv.beacons.push(beacon);
      const core = this.mesh(new THREE.SphereGeometry(0.7, 10, 8), new THREE.MeshBasicMaterial({ color: style.ring }), 0, 1, 0, g);
      iv.beacons.push(core);
      if (inc.type === 'medical') {
        this.box(0, 1, 2.2, 1.1, 0.3, 0.3, new THREE.MeshBasicMaterial({ color: 0xffffff }), g);
        this.box(0, 1, 2.2, 0.3, 1.1, 0.3, new THREE.MeshBasicMaterial({ color: 0xffffff }), g);
      }
    }
    const label = this.label('', style.color, 4.6);
    label.position.y = 6;
    g.add(label);
    iv.label = label;
    g.traverse((o) => { o.userData.pick = { type: 'incident', id: inc.id }; });
    this.incidentViews.set(inc.id, iv);
    return iv;
  }

  // ------------------------------------------------------------------ messages
  worldOf(actorId, sim) {
    if (actorId === 'ENV') return { x: 0, y: 14, z: 0 };
    if (actorId === 'TRUCK-1') {
      const w = toWorld(sim.supplyTruck.pos.x, sim.supplyTruck.pos.z);
      return { x: w.x, y: 4, z: w.z };
    }
    const a = sim.agentById(actorId);
    if (a) {
      const w = toWorld(a.pos.x, a.pos.z);
      return { x: w.x, y: a.role === 'firefighter' ? 4.5 : 3.8, z: w.z };
    }
    return { x: -30, y: 12, z: 0 };
  }
  onMessage(sim, m, now) {
    if (!m || m.type === 'status') return;
    const from = this.worldOf(m.from, sim);
    let to = this.worldOf(m.to, sim);
    if (m.to === 'all' || m.to.startsWith('role:')) to = { x: -30, y: 10, z: 0 };
    const pts = [new THREE.Vector3(from.x, 2, from.z), new THREE.Vector3(to.x, 2, to.z)];
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x5ce1ed }));
    this.scene.add(line);
    this.beams.push([line, now + 700]);

    if (!this.labels) return;
    const text = truncate(m.text || m.type, 40);
    const view = this.agentViews.get(m.from);
    if (view && view.g) {
      if (view.say) view.g.remove(view.say);
      view.say = this.label(text, '#ffe39a', 6.2);
      view.say.position.y = view.truck ? 4.2 : 3.9;
      view.say.visible = this.labels;
      view.g.add(view.say);
      view.until = now + 2400;
    } else {
      const b = this.label(text, '#ffe39a', 6.2);
      b.position.set(from.x, from.y + 3, from.z);
      this.scene.add(b);
      this.bubbles.push([b, now + 2200]);
    }
  }

  // ------------------------------------------------------------------ per-frame sync
  sync(sim, { now, running, speed }) {
    const dt = Math.min(0.05, (now - (this.lastNow || now)) / 1000);
    this.lastNow = now;

    // Agents
    const liveIds = new Set();
    for (const a of sim.agents) {
      liveIds.add(a.id);
      let v = this.agentViews.get(a.id);
      if (!v) v = this.makeAgent(a);
      const w = toWorld(a.pos.x, a.pos.z);
      v.g.position.set(w.x, 0, w.z);
      const offline = a.failed || a.silent;
      v.g.rotation.y = a.heading || 0;
      v.g.rotation.z = offline ? (v.truck ? 0.22 : 1.45) : 0;
      v.g.position.y = offline ? 0.12 : 0;
      if (v.truck) {
        if (v.lamp) v.lamp.material.color.set(offline ? 0x333333 : (now % 400 < 200 ? 0xff2222 : 0x2266ff));
        // Driving: bob the truck slightly while moving.
        if (running && a.state === 'en_route') v.g.position.y = 0.04 * Math.abs(Math.sin(now * 0.02));
      } else {
        const wamp = running && !offline && a.state === 'en_route' ? Math.sin(now * 0.012) * 0.7 : 0;
        if (v.legs) { v.legs[0].rotation.x = wamp; v.legs[1].rotation.x = -wamp; }
        if (v.arms) {
          v.arms[0].rotation.x = -wamp;
          v.arms[1].rotation.x = a.state === 'working' ? -1.6 : wamp;
        }
      }
      if (offline && !v.offlineLabel) {
        v.offlineLabel = this.label('OFFLINE', '#ff8068', 3.2);
        v.offlineLabel.position.y = v.truck ? 4.4 : 3.8;
        v.g.add(v.offlineLabel);
      } else if (!offline && v.offlineLabel) {
        v.g.remove(v.offlineLabel);
        v.offlineLabel = null;
      }
      if (v.say && now > v.until) { v.g.remove(v.say); v.say = null; }
    }
    for (const [id, v] of [...this.agentViews]) {
      if (!liveIds.has(id)) { this.scene.remove(v.g); this.agentViews.delete(id); }
    }

    // Supply truck
    if (this.supplyTruck) {
      const tw = toWorld(sim.supplyTruck.pos.x, sim.supplyTruck.pos.z);
      this.supplyTruck.g.position.set(tw.x, 0, tw.z);
      this.supplyTruck.g.rotation.y = sim.supplyTruck.heading || 0;
      this.supplyTruck.g.visible = true;
    }

    // Incidents
    const liveInc = new Set();
    for (const inc of sim.incidents) {
      if (inc.status === 'completed') continue;
      liveInc.add(inc.id);
      let iv = this.incidentViews.get(inc.id);
      if (!iv) iv = this.makeIncident(inc);
      const style = INCIDENT_STYLE[inc.type] || INCIDENT_STYLE.fire;
      const frac = Math.max(0, 1 - inc.workDone / Math.max(1, inc.workRequired));
      const pulse = 1 + 0.1 * Math.sin(now * 0.008);
      this.drawLabel(iv.label, `${inc.id} ${style.short} · SEV ${inc.severity}`, style.color);
      if (iv.type === 'fire') {
        for (let k = 0; k < iv.cones.length; k++) {
          const c = iv.cones[k];
          c.visible = inc.workDone < inc.workRequired;
          c.scale.setScalar((0.25 + frac * 0.9) * (1 + 0.18 * Math.sin(now * 0.01 + k)) * pulse);
        }
        if (iv.ring) iv.ring.scale.setScalar(1 + 0.05 * Math.sin(now * 0.006));
      } else {
        for (let k = 0; k < iv.beacons.length; k++) {
          const b = iv.beacons[k];
          b.scale.setScalar((0.5 + frac * 0.7) * (1 + 0.12 * Math.sin(now * 0.009 + k)));
        }
      }
      iv.label.position.y = 6;
    }
    for (const [id, iv] of [...this.incidentViews]) {
      if (!liveInc.has(id)) {
        this.scene.remove(iv.g);
        for (const child of iv.g.children) {
          child.geometry?.dispose?.();
        }
        this.incidentViews.delete(id);
      }
    }

    // Blocked roads: orange barriers at the midpoint of each blocked edge.
    const blocked = sim.edges.filter((e) => sim.blocked.has(e.id));
    const seen = new Set();
    for (const e of blocked) {
      seen.add(e.id);
      let b = this.barriers.get(e.id);
      const fromNode = nodePos(e.a);
      const toNode = nodePos(e.b);
      if (!b) {
        b = this.box(0, 0.65, 0, 4.4, 0.9, 0.7, new THREE.MeshBasicMaterial({ color: 0xff9900 }));
        const stripe = this.box(0, 0.72, 0.37, 4.2, 0.28, 0.02, new THREE.MeshBasicMaterial({ color: 0x2b1a00 }), b);
        stripe.position.set(0, 0.62, 0.36);
        this.barriers.set(e.id, b);
      }
      const wA = toWorld(fromNode.x, fromNode.z), wB = toWorld(toNode.x, toNode.z);
      const len = Math.hypot(wB.x - wA.x, wB.z - wA.z);
      const scaleX = Math.max(0.8, len / 4.4);
      b.position.set((wA.x + wB.x) / 2, 0.65, (wA.z + wB.z) / 2);
      b.rotation.y = Math.atan2(wB.x - wA.x, wB.z - wA.z) + Math.PI / 2;
      b.scale.x = scaleX;
      b.visible = true;
    }
    for (const [id, b] of [...this.barriers]) {
      if (!seen.has(id)) { this.scene.remove(b); this.barriers.delete(id); }
    }

    // Working crews spraying at fire incidents they are assigned to.
    for (const a of sim.agents) {
      if (a.role !== 'firefighter') continue;
      const inc = a.taskId ? sim.incidents.find((i) => i.id === a.taskId) : null;
      const on = running && !a.failed && !a.silent && a.state === 'working' && inc && inc.type === 'fire';
      const list = this.crew(a.id);
      const w = toWorld(a.pos.x, a.pos.z);
      list.forEach((m, n) => {
        m.visible = !!on;
        m.drops.forEach((d) => { d.visible = !!on; });
        if (!on) return;
        const top = this.siteTop(inc.x, inc.z);
        m.position.set(w.x + (n ? 1.6 : -1.6), 0, w.z + (n ? 0.8 : -0.8));
        m.rotation.y = Math.atan2(top.x - m.position.x, top.z - m.position.z);
        m.drops.forEach((d, k) => {
          const p = (now * 0.0012 + k / 14) % 1;
          d.position.set(
            m.position.x + (top.x - m.position.x) * p,
            1 + (top.h + 0.5 - 1) * p + Math.sin(p * Math.PI) * 2,
            m.position.z + (top.z - m.position.z) * p,
          );
          d.scale.setScalar(n ? 0.6 + p * 2 : 1);
        });
      });
    }

    // Ambient citizens move on roads (ambience only; they do not affect the simulation).
    for (const c of this.citizens) {
      if (running) {
        c.s += c.d * c.v * (Math.abs(c.s) > 40 ? -1 : 1) * dt * speed * 2;
      }
      const lane = c.road + (c.laneOffset || 0);
      const tx = c.ew ? c.s : lane;
      const tz = c.ew ? lane : c.s;
      c.x = tx; c.z = tz;
      c.g.position.set(tx, 0, tz);
      c.g.rotation.y = c.ew ? (c.d > 0 ? Math.PI / 2 : -Math.PI / 2) : (c.d > 0 ? 0 : Math.PI);
      const sw = running ? Math.sin(now * 0.01) * 0.6 : 0;
      c.g.legs[0].rotation.x = sw; c.g.legs[1].rotation.x = -sw;
    }

    // Beams and floating bubbles expire.
    for (let k = this.beams.length - 1; k >= 0; k--) {
      if (now > this.beams[k][1]) {
        this.scene.remove(this.beams[k][0]);
        this.beams[k][0].geometry.dispose();
        this.beams.splice(k, 1);
      }
    }
    for (let k = this.bubbles.length - 1; k >= 0; k--) {
      if (now > this.bubbles[k][1]) {
        this.scene.remove(this.bubbles[k][0]);
        this.bubbles.splice(k, 1);
      }
    }

    // Selection ring
    if (this.selected) {
      let pos = null;
      if (this.selected.type === 'agent') {
        const a = sim.agentById(this.selected.id);
        if (a) { const w = toWorld(a.pos.x, a.pos.z); pos = { x: w.x, z: w.z }; }
      } else {
        const inc = sim.incidents.find((i) => i.id === this.selected.id);
        if (inc) { const top = this.siteTop(inc.x, inc.z); pos = { x: top.x, z: top.z, y: top.h + 0.4 }; }
      }
      if (pos) {
        this.selectionRing.visible = true;
        this.selectionRing.position.set(pos.x, pos.y ?? 0.35, pos.z);
      } else this.selectionRing.visible = false;
    } else this.selectionRing.visible = false;

    this.updateCamera(now);
    this.renderer.render(this.scene, this.camera);
  }

  updateCamera() {
    if (this.followId) {
      const v = this.agentViews.get(this.followId);
      if (v) {
        const p = v.g.position;
        this.camera.position.set(p.x, 12, p.z + 16);
        this.camera.lookAt(p.x, 2, p.z);
        return;
      }
    }
    this.camera.position.set(
      Math.sin(this.yaw) * Math.cos(this.pitch) * this.zoomD,
      Math.sin(this.pitch) * this.zoomD,
      Math.cos(this.yaw) * Math.cos(this.pitch) * this.zoomD,
    );
    this.camera.lookAt(0, 2, 0);
  }

  // ------------------------------------------------------------------ input
  bindInput() {
    const el = this.renderer.domElement;
    el.style.touchAction = 'none';
    const pts = new Map();
    this.pts = pts;
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: 0, button: e.button });
    });
    el.addEventListener('pointermove', (e) => {
      const o = pts.get(e.pointerId);
      if (!o) return;
      o.moved = Math.max(o.moved, Math.hypot(e.clientX - o.sx, e.clientY - o.sy));
      if (this.onOrbit && this.onOrbit()) return;
      if (pts.size === 1) {
        this.followId = null;
        this.yaw -= (e.clientX - o.x) * 0.006;
        this.pitch = Math.min(1.45, Math.max(0.25, this.pitch + (e.clientY - o.y) * 0.004));
      } else {
        const other = [...pts].find((p) => p[0] !== e.pointerId)?.[1];
        if (other) {
          const d0 = Math.hypot(o.x - other.x, o.y - other.y) || 1;
          const d1 = Math.hypot(e.clientX - other.x, e.clientY - other.y) || 1;
          this.zoom(d0 / d1);
        }
      }
      o.x = e.clientX; o.y = e.clientY;
    });
    const up = (e) => {
      const o = pts.get(e.pointerId);
      pts.delete(e.pointerId);
      if (o && o.moved < 6 && o.button === 0 && this.onClick) this.onClick(e.clientX, e.clientY);
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom(e.deltaY > 0 ? 1.08 : 0.93);
    }, { passive: false });
    addEventListener('resize', () => {
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(innerWidth, innerHeight);
    });
  }
  zoom(k) {
    this.followId = null;
    this.zoomD = Math.min(130, Math.max(18, this.zoomD * k));
  }
  pick(clientX, clientY) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera({ x: (clientX / innerWidth) * 2 - 1, y: 1 - (clientY / innerHeight) * 2 }, this.camera);
    const hits = ray.intersectObjects(this.scene.children, true);
    for (const hit of hits) {
      let o = hit.object;
      while (o) {
        if (o.userData && o.userData.pick) return { pick: o.userData.pick, hit };
        o = o.parent;
      }
      // Ignore transparent helpers (ring, beacons) when picking buildings.
      if (hit.object.isMesh && hit.object.material && !hit.object.material.transparent) return { pick: null, hit };
    }
    return { pick: null, hit: null };
  }
  buildingAt(hit) {
    if (!hit) return null;
    return this.tops.find((t) => Math.hypot(t.x - hit.point.x, t.z - hit.point.z) < 2.8) || null;
  }
}

function roleColorCss(role) {
  if (role === 'coordinator') return '#ffd166';
  if (role === 'rescue') return '#6fe3a8';
  if (role === 'medical') return '#e9f2ff';
  return '#ff8d7c';
}

// Engine node coordinates (0..100) mapped to city world coordinates.
function nodePos(id) { return NODES[id] || { x: 50, z: 50 }; }
