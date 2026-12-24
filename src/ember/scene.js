// EMBER 3D city view. It renders the authoritative simulation state from
// src/sim/engine.js + src/sim/livingCity.js: citizens, civilian traffic,
// buildings and districts, emergency agents, incidents, smoke, wind, signals.
// Nothing here invents behaviour: every position, animation state and label
// is read from the simulation objects.
import * as THREE from 'three';
import { FACILITIES, NODES } from '../sim/config.js';
import { truncate } from './logic.js';

export const SCALE = 0.75;
export const toWorld = (x, z) => ({ x: (x - 50) * SCALE, z: (z - 50) * SCALE });

const ROAD_WORLD = [-30, 0, 30];
const INCIDENT_STYLE = {
  fire: { color: '#ff8068', short: 'FIRE', ring: 0xff5a36 },
  rescue: { color: '#ffd166', short: 'COLLAPSE', ring: 0xffc36b },
  medical: { color: '#7fe3f0', short: 'CASUALTY', ring: 0x5ce1ed },
};
const DISTRICT_WORLD_COLORS = {
  residential: 0x8a7f6a, commercial: 0xb08a5a, industrial: 0x7a746c, civic: 0x6f87a3, transport: 0x8077a0,
};
const BUILDING_TINTS = {
  home: 0xb98a6a, apartment: 0xa98f7a, school: 0xc9a25a, shop: 0xc98a3a, restaurant: 0xc27a55, office: 0x6d8ba3,
  mall: 0xb07a6a, factory: 0x7d7a72, warehouse: 0x8a8478, depot: 0x8f7d68, hospital: 0xd9e2ea, hq: 0x5f7fe0,
  police: 0x5870a8, firestation: 0xc9503f, clinic: 0xd0dde6, government: 0x9aa7b8, busstation: 0x8a7fb0, parking: 0x6f6f78,
};

function mulberry(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function R(a, b, rnd) { return a + rnd() * (b - a); }
function pick(arr, rnd) { return arr[(rnd() * arr.length) | 0]; }
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function nodePos(id) { return NODES[id] || { x: 50, z: 50 }; }

export class EmberScene {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x6f86a3);
    this.scene.fog = new THREE.Fog(0x8d93a6, 85, 190);
    this.camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.4, 320);
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.labels = true;
    this.yaw = 0.7; this.pitch = 0.82; this.zoomD = innerWidth < 700 ? 105 : 80;
    this.target = new THREE.Vector3(0, 1.5, 0);
    this.followId = null;
    this.selected = null;
    this.city = null;
    this.cityGroup = new THREE.Group();
    this.scene.add(this.cityGroup);
    this.layout = null;

    this.agentViews = new Map();
    this.incidentViews = new Map();
    this.barriers = new Map();
    this.crews = new Map();
    this.citizenViews = new Map();
    this.vehicleViews = new Map();
    this.beams = [];
    this.bubbles = [];
    this.buildingTops = [];
    this.buildingLabels = [];
    this.districtLabels = [];
    this.signalLights = [];
    this.matCache = new Map();
    this.geo = {
      box: new THREE.BoxGeometry(1, 1, 1),
      sphere: new THREE.SphereGeometry(1, 10, 8),
      wheel: new THREE.CylinderGeometry(0.32, 0.32, 0.22, 10),
      cone: new THREE.ConeGeometry(0.5, 1.6, 7),
    };

    this.buildBase();
    this.bindInput();
    this.supplyTruck = this.makeSupplyTruck();
    this.selectionRing = this.makeSelectionRing();
  }

  // ------------------------------------------------------------------ helpers
  getMat(color, opts = {}) {
    const key = `${color}|${JSON.stringify(opts)}`;
    if (!this.matCache.has(key)) this.matCache.set(key, new THREE.MeshLambertMaterial({ color, ...opts }));
    return this.matCache.get(key);
  }
  flat(color, opacity = 1, side = THREE.FrontSide) {
    const key = `flat|${color}|${opacity}|${side}`;
    if (!this.matCache.has(key)) this.matCache.set(key, new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side }));
    return this.matCache.get(key);
  }
  mesh(geo, material, x, y, z, parent = this.scene) {
    const o = new THREE.Mesh(geo, material);
    o.position.set(x, y, z);
    o.castShadow = true; o.receiveShadow = true;
    parent.add(o);
    return o;
  }
  box(x, y, z, w, h, d, material, parent = this.scene) {
    const o = this.mesh(this.geo.box, material, x, y, z, parent);
    o.scale.set(w, h, d);
    return o;
  }
  label(text, color, w = 6) {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 80;
    const tex = new THREE.CanvasTexture(c);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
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
    a.fillStyle = '#071521e6';
    a.beginPath(); a.roundRect ? a.roundRect(4, 6, 504, 68, 16) : a.rect(4, 6, 504, 68); a.fill();
    a.strokeStyle = color; a.lineWidth = 3; a.stroke();
    a.fillStyle = color;
    a.font = 'bold 34px Arial';
    a.textAlign = 'center'; a.textBaseline = 'middle';
    a.fillText(String(text), 256, 42, 480);
    info.tex.needsUpdate = true;
  }

  // ------------------------------------------------------------------ static base (lights, ground)
  buildBase() {
    const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x3a3438, 0.85);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffc690, 1.15);
    sun.position.set(-45, 55, 28);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, far: 160 });
    this.scene.add(sun);
    this.sun = sun;
    this.box(0, -0.55, 0, 190, 1, 190, this.getMat(0x2f3a33));
  }

  // ------------------------------------------------------------------ city layout from simulation
  setCity(city) {
    this.city = city || null;
    this.layout = city ? city.layout : null;
    // Clear dynamic city group.
    this.cityGroup.traverse((o) => {
      if (o.userData && o.userData.dispose) o.userData.dispose();
    });
    while (this.cityGroup.children.length) this.cityGroup.remove(this.cityGroup.children[0]);
    for (const m of this.crews.values()) for (const g of m) { this.scene.remove(g); g.traverse((o) => { if (o.geometry) o.geometry.dispose?.(); }); }
    for (const list of [this.citizenViews, this.vehicleViews, this.incidentViews, this.barriers, this.crews]) list.clear();
    this.beams = []; this.bubbles = []; this.buildingTops = []; this.buildingLabels = []; this.districtLabels = []; this.signalLights = [];
    if (!this.layout) return;

    const group = this.cityGroup;
    const rnd = mulberry(2026);
    const asphalt = this.getMat(0x3a3f45), sidewalk = this.getMat(0x9a9790), lawn = this.getMat(0x4c7a44);
    const paint = this.flat(0xe8e4d4), yellow = this.flat(0xe3b53c);
    // Ground inside city bounds.
    this.box(0, -0.32, 0, 78, 0.5, 78, this.getMat(0x435b3f), group);
    // Roads along the engine node grid (world -30, 0, 30).
    for (const r of ROAD_WORLD) {
      this.box(r, -0.2, 0, 5.6, 0.12, 78, asphalt, group);
      this.box(0, -0.2, r, 78, 0.12, 5.6, asphalt, group);
      // Sidewalks both sides.
      for (const s of [-3.5, 3.5]) {
        this.box(r + s, -0.16, 0, 1.5, 0.12, 78, sidewalk, group);
        this.box(0, -0.16, r + s, 78, 0.12, 1.5, sidewalk, group);
      }
      // Lane dashes.
      for (let t = -37; t <= 37; t += 3) {
        if (ROAD_WORLD.some((q) => Math.abs(q - t) < 3.4)) continue;
        this.box(r, -0.13, t, 0.13, 0.02, 1.5, yellow, group);
        this.box(t, -0.13, r, 1.5, 0.02, 0.13, yellow, group);
      }
    }
    // Crossings and traffic signals at the 9 signalised junctions.
    for (const n of this.layout.intersections) {
      const w = toWorld(n.x, n.z);
      for (const sgn of [-1, 1]) {
        for (let k = -2; k <= 2; k++) {
          this.box(w.x + sgn * 3.3, -0.125, w.z + k * 0.7, 1.1, 0.02, 0.34, paint, group);
          this.box(w.x + k * 0.7, -0.125, w.z + sgn * 3.3, 0.34, 0.02, 1.1, paint, group);
        }
      }
      this.box(w.x + 2.3, 1.7, w.z - 2.3, 0.14, 3.4, 0.14, this.getMat(0x23282e), group);
      const ew = this.box(w.x + 2.15, 3.25, w.z - 2.3, 0.22, 0.22, 0.22, this.flat(0x50ff90), group);
      const ns = this.box(w.x + 2.3, 2.85, w.z - 2.15, 0.22, 0.22, 0.22, this.flat(0xff4040), group);
      this.signalLights.push({ ew, ns, x: w.x, z: w.z });
      if (n.id === 'n4' || n.id === 'n1' || n.id === 'n9') {
        const s = this.label(n.name.replace(' Junction', ''), '#9fd8ff', 3.6);
        s.position.set(w.x, 6.2, w.z); this.cityGroup.add(s); this.districtLabels.push(s);
      }
    }
    // Streetlights along roads.
    for (const r of ROAD_WORLD) for (const t of [-38, -22, -8, 8, 22, 38]) {
      for (const s of [-3.9, 3.9]) {
        this.box(r + s, 1.4, t, 0.1, 2.8, 0.1, this.getMat(0x2c3238), group);
        this.box(r + s * 0.93, 2.75, t, 0.5, 0.12, 0.22, this.flat(0xffdf9e), group);
        this.box(t, 1.4, r + s, 0.1, 2.8, 0.1, this.getMat(0x2c3238), group);
        this.box(t, 2.75, r + s * 0.93, 0.22, 0.12, 0.5, this.flat(0xffdf9e), group);
      }
    }

    // Buildings from the simulation layout.
    const roofMat = this.getMat(0x4a4d52), unitMat = this.getMat(0x8b9096);
    for (const b of this.layout.buildings) {
      const w = toWorld(b.x, b.z);
      const bw = b.w * 0.72, bd = b.d * 0.72, bh = b.h;
      const tint = BUILDING_TINTS[b.type] ?? DISTRICT_WORLD_COLORS[b.district] ?? 0x9aa7b8;
      const body = this.box(w.x, bh / 2, w.z, bw, bh, bd, this.getMat(tint), group);
      body.userData.pick = { type: 'building', id: b.id };
      // Roof + rooftop units.
      const roof = this.box(w.x, bh + 0.1, w.z, bw + 0.22, 0.24, bd + 0.22, roofMat, group);
      roof.userData.pick = { type: 'building', id: b.id };
      if (bh > 5.5) this.box(w.x + 0.5, bh + 0.45, w.z - 0.5, bw * 0.3, 0.6, bd * 0.3, unitMat, group);
      // Windows: a glowing strip on each face so types read at a glance.
      const winMat = this.flat(b.type === 'hospital' || b.type === 'clinic' ? 0xdff6ff : 0xffdf9e, 0.75);
      for (const [dx, dz, sw, sd] of [[bw / 2 + 0.02, 0, 0.04, bd * 0.6], [-bw / 2 - 0.02, 0, 0.04, bd * 0.6], [0, bd / 2 + 0.02, bw * 0.6, 0.04], [0, -bd / 2 - 0.02, bw * 0.6, 0.04]]) {
        const strip = this.box(w.x + dx, bh * 0.55, w.z + dz, sw, Math.max(0.5, bh * 0.32), sd, winMat, group);
        strip.userData.pick = { type: 'building', id: b.id };
      }
      // Parking / lot patch beside the building.
      this.box(w.x, -0.14, w.z, bw + 1.4, 0.06, bd + 1.4, sidewalk, group);
      this.buildingTops.push({ id: b.id, x: w.x, z: w.z, h: bh, w: bw, d: bd, building: b });
      if (b.siteId) {
        const s = this.label(b.name, '#ffd68a', 4.6);
        s.position.set(w.x, bh + 2.1, w.z);
        group.add(s); this.buildingLabels.push(s);
      }
    }

    // District labels near each district centre.
    for (const d of this.layout.districts) {
      const w = toWorld(d.center.x, d.center.z);
      const s = this.label(d.name.toUpperCase(), d.color, 3.4);
      s.position.set(w.x, 12.5, w.z);
      group.add(s); this.districtLabels.push(s);
    }

    // Parks, trees and evacuation zones.
    const trunk = this.getMat(0x6b4e37);
    const leaves = [0x3f7d45, 0x5a8f3c, 0x2f6b4f].map((c) => this.getMat(c));
    const tree = (x, z, s = 1) => {
      this.mesh(new THREE.CylinderGeometry(0.09 * s, 0.13 * s, 0.9 * s, 6), trunk, x, 0.45 * s, z, group);
      const crown = this.mesh(new THREE.IcosahedronGeometry(R(0.55, 0.8, rnd) * s, 1), pick(leaves, rnd), x, 1.35 * s, z, group);
      crown.castShadow = true;
    };
    for (const p of this.layout.parks) {
      const w = toWorld(p.x, p.z);
      this.box(w.x, -0.12, w.z, 8.2, 0.14, 8.2, lawn, group);
      this.mesh(new THREE.CylinderGeometry(1.3, 1.3, 0.1, 16), this.getMat(0x3f6f8a), w.x, -0.04, w.z, group);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + 0.4;
        tree(w.x + Math.cos(a) * 3.4, w.z + Math.sin(a) * 3.4, 1.1);
      }
    }
    for (const e of this.layout.evacPoints) {
      const w = toWorld(e.x, e.z);
      const rad = Math.max(2.2, e.radius * 0.75);
      const ring = new THREE.Mesh(new THREE.RingGeometry(rad - 0.22, rad, 36), this.flat(0x60dda4, 0.9, THREE.DoubleSide));
      ring.rotation.x = -Math.PI / 2; ring.position.set(w.x, 0.06, w.z);
      group.add(ring);
      const inner = new THREE.Mesh(new THREE.CircleGeometry(rad - 0.22, 36), this.flat(0x2f8f6a, 0.16, THREE.DoubleSide));
      inner.rotation.x = -Math.PI / 2; inner.position.set(w.x, 0.05, w.z);
      group.add(inner);
      const s = this.label(`EVAC · ${e.name}`, '#7ff0b8', 3.8);
      s.position.set(w.x, 3.4, w.z);
      group.add(s); this.buildingLabels.push(s);
    }
    // Sidewalk trees around the blocks.
    for (let x = -34; x <= 34; x += 6.8) for (let z = -34; z <= 34; z += 6.8) {
      if (ROAD_WORLD.some((r) => Math.abs(r - x) < 4.3) || ROAD_WORLD.some((r) => Math.abs(r - z) < 4.3)) continue;
      tree(x, z, 0.85);
    }

    // Real engine facilities are marked on the city too.
    for (const f of FACILITIES) {
      const w = toWorld(f.x, f.z);
      const text = { COMMAND: 'COMMAND', FIRESTATION: 'FIRE STATION', LOGISTICS: 'SUPPLY DEPOT', MEDDEPOT: 'MEDICAL STORE', HYD1: 'HYDRANT W', HYD2: 'HYDRANT E' }[f.id] || f.name;
      const color = f.kind === 'hydrant' ? '#7fe3f0' : f.kind === 'command' ? '#aabaff' : '#ffd166';
      this.box(w.x, 0.45, w.z, 1.2, 0.9, 1.2, this.getMat(f.kind === 'hydrant' ? 0x3f8fa8 : 0x5a6470), group);
      const s = this.label(text, color, 3.4);
      s.position.set(w.x, 3.2, w.z);
      group.add(s); this.buildingLabels.push(s);
    }
  }

  // ------------------------------------------------------------------ people / vehicles
  person(shirt, pants, skin, hat, opts = {}) {
    const g = new THREE.Group();
    const rig = new THREE.Group(); g.add(rig);
    this.box(0, 1.02, 0, 0.42, 0.62, 0.26, this.getMat(shirt, opts.emissive ? { emissive: new THREE.Color(shirt), emissiveIntensity: 0.25 } : {}), rig);
    const head = this.mesh(this.geo.sphere, this.getMat(skin), 0, 1.5, 0, rig);
    head.scale.setScalar(0.2);
    if (hat != null) {
      const h = this.mesh(this.geo.sphere, this.getMat(hat), 0, 1.58, 0, rig);
      h.scale.set(0.22, 0.14, 0.22);
    }
    const limb = (x, y, c, w, len) => {
      const p = new THREE.Group(); p.position.set(x, y, 0); rig.add(p);
      this.box(0, -len / 2, 0, w, len, w * 1.12, this.getMat(c), p);
      return p;
    };
    const arms = [limb(-0.29, 1.28, shirt, 0.13, 0.58), limb(0.29, 1.28, shirt, 0.13, 0.58)];
    const legs = [limb(-0.11, 0.72, pants, 0.16, 0.72), limb(0.11, 0.72, pants, 0.16, 0.72)];
    g.userData.rig = rig; g.userData.arms = arms; g.userData.legs = legs; g.userData.head = head;
    return g;
  }

  citizenView(c) {
    let v = this.citizenViews.get(c.id);
    if (v) return v;
    const a = c.appearance || {};
    const g = this.person(a.shirt ?? 0x3d6ea8, a.pants ?? 0x26303c, a.skin ?? 0xe3b995, a.hat ?? null);
    g.scale.setScalar(a.scale ?? 1);
    g.traverse((o) => { o.userData.pick = { type: 'citizen', id: c.id }; });
    g.visible = false;
    (this.cityGroup || this.scene).add(g);
    v = { g, id: c.id, bubble: null, bubbleText: '', lastSpeech: null, hidden: false };
    this.citizenViews.set(c.id, v);
    return v;
  }

  vehicleView(v) {
    let view = this.vehicleViews.get(v.id);
    if (view) return view;
    const g = new THREE.Group();
    const body = this.getMat(v.color ?? 0x3d6ea8), dark = this.getMat(0x15181c), glass = this.getMat(0x9fd6e8);
    this.box(0, 0.52, 0, 1.28, 0.5, 2.35, body, g);
    this.box(0, 0.98, -0.12, 1.12, 0.46, 1.15, body, g);
    this.box(0, 1.0, 0.45, 0.98, 0.34, 0.04, glass, g);
    this.box(0, 1.0, -0.7, 0.98, 0.34, 0.04, glass, g);
    for (const [x, z] of [[-0.62, 0.75], [0.62, 0.75], [-0.62, -0.75], [0.62, -0.75]]) {
      const wheel = this.mesh(this.geo.wheel, dark, x, 0.32, z, g);
      wheel.rotation.z = Math.PI / 2;
    }
    const head = this.box(0, 0.58, 1.18, 0.95, 0.14, 0.05, this.flat(0xfff0b0), g);
    const tail = this.box(0, 0.58, -1.18, 0.95, 0.14, 0.05, this.flat(0xaa2222), g);
    g.traverse((o) => { o.userData.pick = { type: 'vehicle', id: v.id }; });
    (this.cityGroup || this.scene).add(g);
    view = { g, id: v.id, head, tail, lastState: '' };
    this.vehicleViews.set(v.id, view);
    return view;
  }

  // ------------------------------------------------------------------ agents / incidents
  makeCrewAssets() {
    this.dropGeo = new THREE.SphereGeometry(0.14, 5, 4);
    this.waterMat = new THREE.MeshBasicMaterial({ color: 0x8fd8ff });
    this.foamMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  }
  crew(id) {
    if (!this.crews.has(id)) {
      this.crews.set(id, [0, 1].map((n) => {
        const g = this.person(0xc9a227, 0x26303c, 0xe3b995, 0xd32f27);
        this.box(0.3, 0.8, 0.15, 0.2, 0.55, 0.2, this.getMat(n ? 0xd32f27 : 0x333333), g);
        g.drops = [...Array(14)].map(() => this.mesh(this.dropGeo, n ? this.foamMat : this.waterMat, 0, 0, 0));
        g.visible = false;
        this.scene.add(g);
        return g;
      }));
    }
    return this.crews.get(id);
  }
  makeAgent(agent) {
    if (agent.role === 'firefighter') return this.makeFireTruck(agent);
    const palette = {
      coordinator: { body: 0xffd166, hat: 0x1e293b },
      rescue: { body: 0x2fc97e, hat: 0xf2c230 },
      medical: { body: 0xf2f6fb, hat: 0xd13c3c },
      logistics: { body: 0x5ce1ed, hat: 0x22303c },
    }[agent.role] || { body: 0x5ce1ed, hat: 0x22303c };
    const g = this.person(palette.body, 0x26303c, 0xe3b995, palette.hat);
    g.scale.setScalar(1.08);
    const name = this.label(agent.id, roleColorCss(agent.role), 2.8);
    name.position.y = 2.9;
    g.add(name);
    const v = { g, legs: g.userData.legs, arms: g.userData.arms, name, kind: agent.role, offlineLabel: null, say: null, until: 0 };
    g.traverse((o) => { o.userData.pick = { type: 'agent', id: agent.id }; });
    this.scene.add(g);
    this.agentViews.set(agent.id, v);
    return v;
  }
  makeFireTruck(agent) {
    const g = new THREE.Group();
    this.scene.add(g);
    const red = this.getMat(0xd32f27), k = this.getMat(0x15181c), w = this.getMat(0xeeeeee), gl = this.getMat(0x9fd6e8);
    this.box(0, 0.95, -0.45, 1.5, 1.1, 2.7, red, g);
    this.box(0, 1.15, 1.45, 1.5, 1.5, 1.1, red, g);
    this.box(0, 1.55, 2.01, 1.3, 0.55, 0.04, gl, g);
    this.box(0, 0.9, -0.45, 1.54, 0.18, 2.7, w, g);
    for (const x of [-0.35, 0.35]) this.box(x, 1.75, -0.45, 0.1, 0.1, 2.8, w, g);
    for (let z = -1.7; z < 1; z += 0.4) this.box(0, 1.75, z, 0.7, 0.07, 0.08, w, g);
    for (const x of [-0.75, 0.75]) for (const z of [-1.3, -0.4, 1.4]) {
      const c = this.mesh(this.geo.wheel, k, x, 0.4, z, g);
      c.rotation.z = Math.PI / 2; c.scale.setScalar(1.15);
    }
    const lamp = this.box(0, 2.02, 1.45, 1, 0.2, 0.3, this.flat(0xff2222), g);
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
    const white = this.getMat(0xe9eef5), blue = this.getMat(0x2f6fed), dark = this.getMat(0x15181c), gl = this.getMat(0x9fd6e8);
    this.box(0, 1.05, -0.35, 1.6, 1.3, 2.8, white, g);
    this.box(0, 1.25, 1.5, 1.5, 1.5, 1.1, blue, g);
    this.box(0, 1.65, 2.06, 1.3, 0.5, 0.04, gl, g);
    for (const x of [-0.78, 0.78]) for (const z of [-1.3, 1.4]) {
      const c = this.mesh(this.geo.wheel, dark, x, 0.38, z, g);
      c.rotation.z = Math.PI / 2; c.scale.setScalar(1.1);
    }
    const name = this.label('SUPPLY', '#bcd4ff', 3);
    name.position.y = 2.9;
    g.add(name);
    g.userData.supply = true;
    return { g, name };
  }
  makeSelectionRing() {
    const mesh = new THREE.Mesh(new THREE.RingGeometry(1.35, 1.75, 32), new THREE.MeshBasicMaterial({ color: 0x5ce1ed, side: THREE.DoubleSide, transparent: true, opacity: 0.9 }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.25;
    mesh.visible = false;
    this.scene.add(mesh);
    return mesh;
  }
  setSelected(type, id) { this.selected = type ? { type, id } : null; }
  setLabels(flag) {
    this.labels = flag;
    for (const v of this.agentViews.values()) { v.name.visible = flag; if (v.offlineLabel) v.offlineLabel.visible = flag; if (v.say) v.say.visible = flag; }
    for (const iv of this.incidentViews.values()) iv.label.visible = flag;
    for (const s of [...this.buildingLabels, ...this.districtLabels]) s.visible = flag;
    for (const cv of this.citizenViews.values()) if (cv.bubble) cv.bubble.visible = flag;
    for (const s of this.facilityLabels || []) s.visible = flag;
  }
  setFollow(id) { this.followId = id; }
  resetView() {
    this.yaw = 0.7; this.pitch = 0.82; this.zoomD = innerWidth < 700 ? 105 : 80;
    this.target.set(0, 1.5, 0);
    this.followId = null;
  }
  focusDistrict(districtId) {
    if (!this.layout) return;
    const d = this.layout.districts.find((x) => x.id === districtId);
    if (!d) return;
    const w = toWorld(d.center.x, d.center.z);
    this.followId = null;
    this.target.set(w.x, 1.5, w.z);
    this.zoomD = 42;
    this.yaw = 0.65; this.pitch = 0.86;
  }

  // ------------------------------------------------------------------ messages from engine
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
    const c = sim.city?.citizenById?.get(actorId);
    if (c) { const w = toWorld(c.pos.x, c.pos.z); return { x: w.x, y: 3.1, z: w.z }; }
    return { x: -30, y: 12, z: 0 };
  }
  onMessage(sim, m, now) {
    if (!m || m.type === 'status') return;
    const from = this.worldOf(m.from, sim);
    let to = this.worldOf(m.to, sim);
    if (m.to === 'all' || m.to === 'citizens' || m.to === 'C-1' || (typeof m.to === 'string' && m.to.startsWith('role:'))) to = { x: 0, y: 10, z: 0 };
    const pts = [new THREE.Vector3(from.x, 2, from.z), new THREE.Vector3(to.x, 2, to.z)];
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x5ce1ed, transparent: true, opacity: 0.7 }));
    this.scene.add(line);
    this.beams.push([line, now + 700]);
    const text = truncate(m.text || m.type, 44);
    const view = this.agentViews.get(m.from);
    if (view && view.g && m.from !== 'C-1') {
      if (view.say) view.g.remove(view.say);
      view.say = this.label(text, '#ffe39a', 6.2);
      view.say.position.y = view.truck ? 4.2 : 3.9;
      view.say.visible = this.labels;
      view.g.add(view.say);
      view.until = now + 2600;
    } else {
      const b = this.label(text, m.from === 'C-1' ? '#ffd166' : '#ffe39a', 6.2);
      b.position.set(from.x, from.y + 2.5, from.z);
      this.scene.add(b);
      this.bubbles.push([b, now + 2400]);
    }
  }

  // ------------------------------------------------------------------ incidents
  siteTop(x, z) {
    const w = toWorld(x, z);
    let best = this.buildingTops[0] || { x: 0, z: 0, h: 6 }, bestD = Infinity;
    for (const top of this.buildingTops) {
      const d = Math.hypot(top.x - w.x, top.z - w.z);
      if (d < bestD) { bestD = d; best = top; }
    }
    return best;
  }
  makeIncident(inc) {
    const top = this.siteTop(inc.x, inc.z);
    const style = INCIDENT_STYLE[inc.type] || INCIDENT_STYLE.fire;
    const g = new THREE.Group();
    g.position.set(top.x, top.h, top.z);
    (this.cityGroup || this.scene).add(g);
    const iv = { g, top, label: null, cones: [], beacons: [], ring: null, hazard: null, smoke: [], type: inc.type, id: inc.id, x: top.x, z: top.z };
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.1, 30), this.flat(style.ring, 0.85, THREE.DoubleSide));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.3 - top.h; g.add(ring); iv.ring = ring;
    // Hazard / warning zone on the ground (radius comes from the simulation).
    const hazard = new THREE.Mesh(new THREE.CircleGeometry(1, 40), this.flat(style.ring, 0.13, THREE.DoubleSide));
    hazard.rotation.x = -Math.PI / 2; hazard.position.y = 0.12; hazard.scale.setScalar(4); g.add(hazard); iv.hazard = hazard;
    if (inc.type === 'fire') {
      for (let k = 0; k < 8; k++) {
        const cone = this.mesh(new THREE.ConeGeometry(0.5, 1.6 + (k % 3) * 0.5, 7), this.flat([0xff3d12, 0xff8a18, 0xffd34a][k % 3]), Math.cos(k * 2.4) * 1.5, 1.1, Math.sin(k * 2.4) * 1.5, g);
        cone.material = this.flat([0xff3d12, 0xff8a18, 0xffd34a][k % 3], 0.92);
        iv.cones.push(cone);
      }
      // Smoke puffs: rise and drift with the simulation wind; size follows fire intensity.
      for (let k = 0; k < 14; k++) {
        const puff = this.mesh(new THREE.IcosahedronGeometry(0.7, 0), new THREE.MeshBasicMaterial({ color: 0x3d3a3a, transparent: true, opacity: 0.38, depthWrite: false }), 0, 0, 0, g);
        puff.userData.phase = k / 14; puff.castShadow = false;
        iv.smoke.push(puff);
      }
    } else {
      const beacon = this.mesh(new THREE.CylinderGeometry(0.35, 0.9, 5, 10, 1, true), this.flat(style.ring, 0.5), 0, 2.5, 0, g);
      iv.beacons.push(beacon);
      const core = this.mesh(new THREE.SphereGeometry(0.65, 10, 8), this.flat(style.ring), 0, 1, 0, g);
      iv.beacons.push(core);
      if (inc.type === 'medical') {
        this.box(0, 1, 2.2, 1.1, 0.3, 0.3, this.flat(0xffffff), g);
        this.box(0, 1, 2.2, 0.3, 1.1, 0.3, this.flat(0xffffff), g);
      }
    }
    const label = this.label('', style.color, 4.8);
    label.position.y = 6.5;
    g.add(label);
    iv.label = label;
    g.traverse((o) => { o.userData.pick = { type: 'incident', id: inc.id }; });
    this.incidentViews.set(inc.id, iv);
    return iv;
  }

  // ------------------------------------------------------------------ per-frame sync
  sync(sim, { now, running, speed }) {
    const dt = Math.min(0.06, (now - (this.lastNow || now)) / 1000);
    this.lastNow = now;
    const city = sim.city;
    if (city && city.layout !== this.layout) this.setCity(city);
    const tSec = now / 1000;

    // Agents.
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
      if (offline) v.g.position.y = 0.12;
      if (v.truck) {
        if (v.lamp) v.lamp.material.color.set(offline ? 0x333333 : (now % 400 < 200 ? 0xff2222 : 0x2266ff));
        if (running && a.state === 'en_route') v.g.position.y = 0.04 * Math.abs(Math.sin(now * 0.02));
      } else {
        const moving = running && !offline && a.state === 'en_route';
        const wamp = moving ? Math.sin(now * 0.014) * 0.75 : 0;
        if (v.legs) { v.legs[0].rotation.x = wamp; v.legs[1].rotation.x = -wamp; }
        if (v.arms) {
          v.arms[0].rotation.x = moving ? -wamp : (a.state === 'working' && running ? Math.sin(now * 0.012) * 0.5 - 1.2 : 0);
          v.arms[1].rotation.x = a.state === 'working' && running ? -1.6 : (moving ? wamp : 0);
        }
      }
      if (offline && !v.offlineLabel) {
        v.offlineLabel = this.label('OFFLINE', '#ff8068', 3.2);
        v.offlineLabel.position.y = v.truck ? 4.4 : 3.8;
        if (v.g.parent !== this.scene) this.scene.add(v.g);
        v.g.add(v.offlineLabel);
      } else if (!offline && v.offlineLabel) {
        v.g.remove(v.offlineLabel); v.offlineLabel = null;
      }
      if (v.say && now > v.until) { v.g.remove(v.say); v.say = null; }
    }
    for (const [id, v] of [...this.agentViews]) {
      if (!liveIds.has(id)) { this.scene.remove(v.g); this.agentViews.delete(id); }
    }

    // Supply truck.
    if (this.supplyTruck) {
      const tw = toWorld(sim.supplyTruck.pos.x, sim.supplyTruck.pos.z);
      this.supplyTruck.g.position.set(tw.x, 0, tw.z);
      this.supplyTruck.g.rotation.y = sim.supplyTruck.heading || 0;
    }

    // Signal lights follow the same phase as the traffic simulation.
    const phase = Math.floor(sim.t / 6) % 2;
    for (const s of this.signalLights) {
      s.ew.material.color.set(phase === 0 ? 0x50ff90 : 0xff4040);
      s.ns.material.color.set(phase === 1 ? 0x50ff90 : 0xff4040);
    }

    // Citizens.
    if (city) {
      const liveC = new Set();
      const wave = [0, 1, 2].map((k) => Math.sin(now * 0.004 + k * 2.1));
      for (const c of city.citizens) {
        liveC.add(c.id);
        const v = this.citizenView(c);
        const insideCar = c.mode === 'driving' || (c.mode === 'entering' && c.enterTimer > 0.45) || (c.mode === 'exiting' && c.exitTimer > 0.5);
        const docked = c.mode === 'walk' && c.path.length === 0 && c.atBuildingId;
        let w = toWorld(c.pos.x, c.pos.z);
        if (docked) {
          const b = city.buildingById.get(c.atBuildingId);
          if (b) {
            const h = hashStr(c.id + b.id);
            const side = h % 4, off = ((h >> 3) % 100) / 100 - 0.5;
            const bw = b.w * 0.36 + 1.8, bd = b.d * 0.36 + 1.8;
            let bx = b.x, bz = b.z;
            if (side === 0) { bx += bw; bz += off * b.d * 0.6; }
            else if (side === 1) { bx -= bw; bz += off * b.d * 0.6; }
            else if (side === 2) { bx += off * b.w * 0.6; bz += bd; }
            else { bx += off * b.w * 0.6; bz -= bd; }
            w = toWorld(bx, bz);
          }
        }
        v.g.visible = !insideCar;
        v.hidden = insideCar;
        if (insideCar) { if (v.bubble) v.bubble.visible = false; continue; }
        v.g.position.set(w.x, 0, w.z);
        v.g.rotation.y = c.heading || 0;
        const rig = v.g.userData.rig, legs = v.g.userData.legs, arms = v.g.userData.arms;
        const walking = c.mode === 'walk' && c.path.length > 0;
        const fast = c.urgency >= 0.99;
        const stride = walking && running ? Math.sin(now * (fast ? 0.018 : 0.011) * speed + c.stepPhase) : 0;
        legs[0].rotation.x = stride * (fast ? 0.95 : 0.55);
        legs[1].rotation.x = -stride * (fast ? 0.95 : 0.55);
        if (c.activity === 'talking' || (c.speech && c.speechUntil > sim.t)) {
          arms[0].rotation.x = -0.9 + wave[0] * 0.45; arms[1].rotation.x = -0.9 + wave[2] * 0.45;
        } else if (c.activity === 'seeking_help') {
          arms[0].rotation.x = -2.5 + wave[1] * 0.4; arms[1].rotation.x = -2.5 - wave[1] * 0.4;
        } else {
          arms[0].rotation.x = -stride * 0.6; arms[1].rotation.x = stride * 0.6;
        }
        rig.rotation.x = fast && walking ? 0.16 + Math.abs(stride) * 0.08 : 0;
        rig.position.y = walking && running ? Math.abs(stride) * 0.06 : 0;
        // Speech bubble reflects the simulation's own c.speech text.
        const speaking = Boolean(c.speech && c.speechUntil > sim.t);
        if (speaking) {
          if (v.bubbleText !== c.speech) {
            if (!v.bubble) { v.bubble = this.label(c.speech, '#ffe39a', 6.0); v.bubble.position.y = 2.6; v.g.add(v.bubble); }
            else this.drawLabel(v.bubble, truncate(c.speech, 46), '#ffe39a');
            v.bubbleText = c.speech;
          }
          v.bubble.visible = this.labels;
        } else if (v.bubble) { v.bubble.visible = false; v.bubbleText = ''; }
      }
      for (const [id, v] of [...this.citizenViews]) {
        if (!liveC.has(id)) { (this.cityGroup || this.scene).remove(v.g); this.citizenViews.delete(id); }
      }

      // Civilian vehicles.
      const liveV = new Set();
      for (const car of city.vehicles) {
        liveV.add(car.id);
        const vv = this.vehicleView(car);
        const w = toWorld(car.pos.x, car.pos.z);
        vv.g.position.set(w.x, 0, w.z);
        vv.g.rotation.y = car.heading || 0;
        // Brake lights when stopped or yielding, headlights when driving at night-ish light.
        vv.tail.material = car.waitSignal || car.yielding || car.yieldTimer > 0 ? this.flat(0xff3b30) : this.flat(0x7a2020);
        vv.head.material = car.state === 'driving' ? this.flat(0xfff2b8) : this.flat(0x777760);
        vv.g.position.y = car.state === 'driving' && running ? 0.015 * Math.abs(Math.sin(now * 0.02)) : 0;
      }
      for (const [id, vv] of [...this.vehicleViews]) {
        if (!liveV.has(id)) { (this.cityGroup || this.scene).remove(vv.g); this.vehicleViews.delete(id); }
      }
    }

    // Incidents: flames, smoke with wind, hazard zones.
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
      const hazardR = city && city.hazardRadius ? city.hazardRadius(inc) * SCALE : 7.5;
      if (iv.hazard) {
        iv.hazard.scale.setScalar(hazardR);
        iv.hazard.material.opacity = 0.10 + 0.05 * Math.sin(now * 0.004);
      }
      if (iv.ring) iv.ring.scale.setScalar(1 + 0.05 * Math.sin(now * 0.006));
      if (iv.type === 'fire') {
        for (let k = 0; k < iv.cones.length; k++) {
          const c = iv.cones[k];
          c.visible = inc.workDone < inc.workRequired;
          c.scale.setScalar((0.3 + frac * 0.95) * (1 + 0.2 * Math.sin(now * 0.01 + k)) * pulse);
        }
        const windAngle = city ? city.wind.angle : 0.7;
        const wx = Math.sin(windAngle), wz = Math.cos(windAngle);
        const windSpeed = city ? city.wind.speed : 0.6;
        for (const puff of iv.smoke) {
          puff.visible = inc.workDone < inc.workRequired;
          const p = (tSec * (0.12 + frac * 0.16) + puff.userData.phase) % 1;
          const drift = p * (5 + windSpeed * 8);
          const swirl = Math.sin(p * 9 + puff.userData.phase * 12) * (0.5 + p * 1.2);
          puff.position.set(wx * drift + swirl, 0.8 + p * (9 + frac * 4), wz * drift - swirl * 0.6);
          const sc = (0.35 + p * 1.9) * (0.55 + frac * 0.7);
          puff.scale.setScalar(sc);
          puff.material.opacity = Math.max(0, 0.46 * (1 - p) * (0.5 + frac * 0.6));
        }
      } else {
        for (let k = 0; k < iv.beacons.length; k++) {
          const b = iv.beacons[k];
          b.scale.setScalar((0.5 + frac * 0.7) * (1 + 0.12 * Math.sin(now * 0.009 + k)));
        }
      }
    }
    for (const [id, iv] of [...this.incidentViews]) {
      if (!liveInc.has(id)) {
        (iv.g.parent || this.scene).remove(iv.g);
        iv.g.traverse((o) => { if (o.geometry && o.geometry !== this.geo.box && o.geometry !== this.geo.cone) o.geometry.dispose?.(); });
        this.incidentViews.delete(id);
      }
    }

    // Blocked roads.
    const seen = new Set();
    for (const e of sim.edges) {
      if (!sim.blocked.has(e.id)) continue;
      seen.add(e.id);
      let b = this.barriers.get(e.id);
      if (!b) {
        b = this.box(0, 0.65, 0, 4.4, 0.9, 0.7, this.flat(0xff9900));
        this.box(0, 0.62, 0.37, 4.2, 0.28, 0.02, this.flat(0x2b1a00), b);
        this.barriers.set(e.id, b);
      }
      const wA = toWorld(nodePos(e.a).x, nodePos(e.a).z), wB = toWorld(nodePos(e.b).x, nodePos(e.b).z);
      const len = Math.hypot(wB.x - wA.x, wB.z - wA.z);
      b.position.set((wA.x + wB.x) / 2, 0.65, (wA.z + wB.z) / 2);
      b.rotation.y = Math.atan2(wB.x - wA.x, wB.z - wA.z) + Math.PI / 2;
      b.scale.x = Math.max(0.8, len / 4.4);
      b.visible = true;
    }
    for (const [id, b] of [...this.barriers]) {
      if (!seen.has(id)) { this.scene.remove(b); this.barriers.delete(id); }
    }

    // Firefighter crews spraying water/foam at their assigned fire.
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
        m.userData.legs[0].rotation.x = Math.sin(now * 0.008 + n) * 0.25;
        m.userData.arms[1].rotation.x = -1.5;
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

    // Beams, floating bubbles and crew puffs expire.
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
        if (this.bubbles[k][0].userData.label) this.bubbles[k][0].userData.label.tex.dispose();
        if (this.bubbles[k][0].material) { this.bubbles[k][0].material.map?.dispose(); this.bubbles[k][0].material.dispose(); }
        this.bubbles.splice(k, 1);
      }
    }

    // Selection ring.
    this.selectionRing.visible = false;
    if (this.selected) {
      const pos = this.selectionPos(this.selected, sim);
      if (pos) { this.selectionRing.visible = true; this.selectionRing.position.set(pos.x, pos.y ?? 0.22, pos.z); }
    }

    this.updateCamera();
    this.renderer.render(this.scene, this.camera);
  }

  selectionPos(sel, sim) {
    if (sel.type === 'agent') {
      const a = sim.agentById(sel.id);
      if (a) { const w = toWorld(a.pos.x, a.pos.z); return { x: w.x, z: w.z }; }
    } else if (sel.type === 'citizen') {
      const c = sim.city?.citizenById.get(sel.id);
      if (c) { const w = toWorld(c.pos.x, c.pos.z); return { x: w.x, z: w.z, y: 0.25 }; }
    } else if (sel.type === 'vehicle') {
      const v = sim.city?.vehicleById.get(sel.id);
      if (v) { const w = toWorld(v.pos.x, v.pos.z); return { x: w.x, z: w.z, y: 0.3 }; }
    } else if (sel.type === 'building') {
      const b = sim.city?.buildingById.get(sel.id);
      if (b) { const w = toWorld(b.x, b.z); return { x: w.x, z: w.z, y: 0.15 }; }
    } else if (sel.type === 'incident') {
      const inc = sim.incidents.find((i) => i.id === sel.id);
      if (inc) { const top = this.siteTop(inc.x, inc.z); return { x: top.x, z: top.z, y: top.h + 0.4 }; }
    }
    return null;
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
    const t = this.target;
    this.camera.position.set(
      t.x + Math.sin(this.yaw) * Math.cos(this.pitch) * this.zoomD,
      t.y + Math.sin(this.pitch) * this.zoomD,
      t.z + Math.cos(this.yaw) * Math.cos(this.pitch) * this.zoomD,
    );
    this.camera.lookAt(t.x, t.y, t.z);
  }

  // ------------------------------------------------------------------ input
  bindInput() {
    const el = this.renderer.domElement;
    el.style.touchAction = 'none';
    const pts = new Map();
    this.pts = pts;
    const drag = { active: false, button: 0, sx: 0, sy: 0, pan: false };
    this.drag = drag;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: 0, button: e.button });
      Object.assign(drag, { active: true, button: e.button, sx: e.clientX, sy: e.clientY, pan: e.button === 2 || e.shiftKey });
    });
    el.addEventListener('pointermove', (e) => {
      const o = pts.get(e.pointerId);
      if (!o) return;
      const dx = e.clientX - o.x, dy = e.clientY - o.y;
      o.moved = Math.max(o.moved, Math.hypot(e.clientX - o.sx, e.clientY - o.sy));
      if (this.onOrbit && this.onOrbit()) return;
      if (pts.size === 1) {
        if (drag.pan) {
          // Pan the camera target along the ground plane.
          const s = this.zoomD * 0.0016;
          const cosY = Math.cos(this.yaw), sinY = Math.sin(this.yaw);
          this.target.x -= (dx * cosY - dy * sinY * 1.6) * s;
          this.target.z -= (-dx * sinY - dy * cosY * 1.6) * s;
          this.target.x = Math.max(-35, Math.min(35, this.target.x));
          this.target.z = Math.max(-35, Math.min(35, this.target.z));
        } else {
          this.followId = null;
          this.yaw -= dx * 0.006;
          this.pitch = Math.min(1.42, Math.max(0.22, this.pitch + dy * 0.004));
        }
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
      if (!pts.size) drag.active = false;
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
    this.zoomD = Math.min(135, Math.max(14, this.zoomD * k));
  }
  pick(clientX, clientY) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera({ x: (clientX / innerWidth) * 2 - 1, y: 1 - (clientY / innerHeight) * 2 }, this.camera);
    const hits = ray.intersectObjects(this.scene.children, true);
    for (const hit of hits) {
      let o = hit.object;
      while (o) {
        if (o.userData && o.userData.pick && o.visible) {
          // Skip hidden citizens inside vehicles.
          let hidden = false, p = o;
          while (p) { if (p.visible === false) { hidden = true; break; } p = p.parent; }
          if (!hidden) return { pick: o.userData.pick, hit };
        }
        o = o.parent;
      }
      if (hit.object.isMesh && hit.object.material && !hit.object.material.transparent) return { pick: null, hit };
    }
    return { pick: null, hit: null };
  }
  buildingAt(hit) {
    if (!hit) return null;
    return this.buildingTops.find((t) => Math.hypot(t.x - hit.point.x, t.z - hit.point.z) < 3) || null;
  }
}

function roleColorCss(role) {
  if (role === 'coordinator') return '#ffd166';
  if (role === 'rescue') return '#6fe3a8';
  if (role === 'medical') return '#e9f2ff';
  if (role === 'logistics') return '#7fe3f0';
  return '#ff8d7c';
}
