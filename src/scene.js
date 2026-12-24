// Three.js rendering layer — cozy low-poly rescue town diorama.
// It only visualises Simulation state; no decisions live here.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { NODES, EDGES, ROAD_NAMES, SITES, FACILITIES, ROLE_SPECS, facility } from './sim/config.js';

const BASE_Y = 0.22; // top of the town plaza slab

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function roundedSlab(w, h, r, depth, mat) {
  const geo = new THREE.ExtrudeGeometry(roundedRectShape(w, h, r), {
    depth, bevelEnabled: true, bevelThickness: 0.18, bevelSize: 0.28, bevelSegments: 2, curveSegments: 10,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.receiveShadow = true;
  return mesh;
}

function roundRect2D(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

// Dark rounded badge with a bold title and a small subtitle (like a floating name plate).
function makeBadge(title, subtitle = '', opts = {}) {
  const { titleSize = 52, subSize = 27, scale = 5.4, dotColor = null } = opts;
  const W = 512, H = 168;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const font = (px, weight = 700) => `${weight} ${px}px Inter, "Segoe UI", system-ui, -apple-system, sans-serif`;

  ctx.font = font(titleSize);
  const tw = ctx.measureText(title).width;
  ctx.font = font(subSize, 600);
  const sw = subtitle ? ctx.measureText(subtitle).width : 0;
  const contentW = Math.max(tw, sw);
  const dotPad = dotColor ? 28 : 0;
  const w = Math.min(W - 10, Math.max(contentW + dotPad + 44, 96));
  const h = subtitle ? 118 : 86;
  const x = (W - w) / 2, y = (H - h) / 2;

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 4;
  roundRect2D(ctx, x, y, w, h, 26);
  ctx.fillStyle = opts.bg || 'rgba(28,32,38,0.94)';
  ctx.fill();
  ctx.restore();
  roundRect2D(ctx, x + 1.5, y + 1.5, w - 3, h - 3, 25);
  ctx.lineWidth = 3;
  ctx.strokeStyle = opts.border || 'rgba(255,255,255,0.18)';
  ctx.stroke();

  let cx = W / 2;
  if (dotColor) {
    const dx = W / 2 - w / 2 + 22;
    ctx.beginPath();
    ctx.arc(dx, H / 2, 8, 0, Math.PI * 2);
    ctx.fillStyle = dotColor;
    ctx.fill();
    cx = W / 2 + 12;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = font(titleSize);
  ctx.fillStyle = opts.fg || '#ffffff';
  ctx.fillText(title, cx, subtitle ? H / 2 - 24 : H / 2 + 1);
  if (subtitle) {
    ctx.font = font(subSize, 600);
    ctx.fillStyle = opts.subFg || '#aeb6c2';
    ctx.fillText(subtitle, cx, H / 2 + 27);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(scale, scale * (H / W), 1);
  sprite.renderOrder = 30;
  sprite.userData.labelKey = `${title}|${subtitle}`;
  return sprite;
}

function swapBadge(group, oldSprite, title, subtitle, opts) {
  if (oldSprite && oldSprite.userData.labelKey === `${title}|${subtitle}`) return oldSprite;
  const pos = oldSprite ? oldSprite.position.clone() : new THREE.Vector3(0, 5.5, 0);
  if (oldSprite) {
    group.remove(oldSprite);
    oldSprite.material.map?.dispose();
    oldSprite.material.dispose();
  }
  const sprite = makeBadge(title, subtitle, opts);
  sprite.position.copy(pos);
  group.add(sprite);
  return sprite;
}

const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);

function lerpAngle(a, b, t) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * Math.min(1, Math.max(0, t));
}

// deterministic small RNG for decorative props
function seeded(n) {
  let s = n >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const PASTELS = ['#f4e3c3', '#f7d8c4', '#dcead6', '#d9e5f5', '#ece1f3', '#f6e8bb', '#e9d5c1', '#d6e8e4'];
const ROOFS = ['#d97b5a', '#4f8f8f', '#8b6f9e', '#c96f6f', '#5f936d', '#b98545'];

function siteHeight(i) {
  return 4.4 + (i % 3) * 0.9;
}
function siteRoofY(siteId) {
  const i = Math.max(0, SITES.findIndex((s) => s.id === siteId));
  return BASE_Y + siteHeight(i) + 0.7;
}

// ---------------------------------------------------------------------------
// vehicles (fire truck, rescue vehicle, ambulance, supply truck) and
// communication bubbles
// ---------------------------------------------------------------------------
const VEHICLE_STYLE = {
  fire: { body: 0xd9483b, stripe: 0xfff1dc, cabin: 0xf6efe2, ladder: true },
  rescue: { body: 0x2f86c4, stripe: 0xf1f7ff, cabin: 0xe8f3ff, ladder: false },
  ambulance: { body: 0xf4f5ef, stripe: 0x3ddc97, cabin: 0xe9f3ec, ladder: false },
  supply: { body: 0xc98a3c, stripe: 0xfff3e0, cabin: 0xead9b8, ladder: false },
};

function makeVehicle(kind) {
  const style = VEHICLE_STYLE[kind] || VEHICLE_STYLE.rescue;
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: style.body, roughness: 0.55, metalness: 0.1, flatShading: true });
  const stripeMat = new THREE.MeshStandardMaterial({ color: style.stripe, roughness: 0.55, flatShading: true });
  const cabinMat = new THREE.MeshStandardMaterial({ color: style.cabin, roughness: 0.5, flatShading: true });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x3a4a5c, roughness: 0.25, metalness: 0.35 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.8, flatShading: true });
  const add = (geo, mat, x, y, z) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    g.add(m);
    return m;
  };
  // chassis + cabin (front is +Z)
  add(new THREE.BoxGeometry(1.9, 0.62, 4.3), bodyMat, 0, 0.78, 0);
  add(new THREE.BoxGeometry(1.92, 0.22, 4.32), stripeMat, 0, 1.02, 0);
  add(new THREE.BoxGeometry(1.82, 0.78, 1.25), cabinMat, 0, 1.46, 1.28);
  add(new THREE.BoxGeometry(1.62, 0.42, 0.1), glassMat, 0, 1.56, 1.92);
  for (const side of [-1, 1]) add(new THREE.BoxGeometry(0.1, 0.4, 0.8), glassMat, side * 0.92, 1.56, 1.2);

  // wheels
  const wheels = [];
  const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.32, 12);
  for (const [wx, wz] of [[-0.96, 1.25], [0.96, 1.25], [-0.96, -1.3], [0.96, -1.3]]) {
    const w = new THREE.Mesh(wheelGeo, darkMat);
    w.rotation.z = Math.PI / 2;
    w.position.set(wx, 0.42, wz);
    w.castShadow = true;
    g.add(w);
    wheels.push(w);
  }

  // flashing light bar
  const lightMat = new THREE.MeshStandardMaterial({ color: 0xff5a4a, emissive: 0xff3b2a, emissiveIntensity: 1.6, roughness: 0.4 });
  add(new THREE.BoxGeometry(1.2, 0.16, 0.34), lightMat, 0, 1.94, 0.95);

  if (style.ladder) {
    const metal = new THREE.MeshStandardMaterial({ color: 0xd7dde4, roughness: 0.4, metalness: 0.4 });
    for (const sx of [-0.32, 0.32]) add(new THREE.BoxGeometry(0.1, 0.1, 3.0), metal, sx, 2.02, -0.75);
    for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(0.74, 0.07, 0.08), metal, 0, 2.02, -2.1 + i * 0.52);
  } else if (kind === 'rescue') {
    add(new THREE.BoxGeometry(1.3, 0.42, 1.6), new THREE.MeshStandardMaterial({ color: 0xffd166, roughness: 0.6, flatShading: true }), 0, 1.34, -1.0);
    add(new THREE.BoxGeometry(0.8, 0.34, 0.9), darkMat, 0.1, 1.7, -0.9);
  } else if (kind === 'ambulance') {
    const crossMat = new THREE.MeshStandardMaterial({ color: 0x3ddc97, emissive: 0x1f9f68, emissiveIntensity: 0.9, roughness: 0.5 });
    add(new THREE.BoxGeometry(0.7, 0.2, 0.2), crossMat, 0, 1.62, -0.2);
    add(new THREE.BoxGeometry(0.2, 0.2, 0.7), crossMat, 0, 1.62, -0.2);
  } else if (kind === 'supply') {
    const crateMat = new THREE.MeshStandardMaterial({ color: 0xa9714d, roughness: 0.85, flatShading: true });
    add(new THREE.BoxGeometry(1.5, 0.7, 0.9), crateMat, 0, 1.45, -1.4);
    add(new THREE.BoxGeometry(1.3, 0.55, 0.8), crateMat, 0, 1.4, -0.4);
  }
  g.scale.setScalar(1.08);
  return { group: g, wheels, lightMat, kind };
}

function makeBubble(text, colorHex = '#ffb020') {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const font = (px, w = 700) => `${w} ${px}px Inter, "Segoe UI", system-ui, sans-serif`;
  let size = 34;
  ctx.font = font(size);
  let tw = ctx.measureText(text).width;
  if (tw > 430) { size = Math.max(20, Math.floor(34 * 430 / tw)); ctx.font = font(size); tw = ctx.measureText(text).width; }
  const w = Math.min(500, tw + 54);
  const h = 78;
  const x = (512 - w) / 2, y = 14;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.4)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 3;
  roundRect2D(ctx, x, y, w, h, 22);
  ctx.fillStyle = 'rgba(255,252,244,0.97)';
  ctx.fill();
  ctx.restore();
  roundRect2D(ctx, x + 2, y + 2, w - 4, h - 4, 20);
  ctx.lineWidth = 4;
  ctx.strokeStyle = colorHex;
  ctx.stroke();
  // little tail
  ctx.beginPath();
  ctx.moveTo(244, y + h - 2); ctx.lineTo(268, y + h - 2); ctx.lineTo(256, y + h + 18);
  ctx.closePath(); ctx.fillStyle = 'rgba(255,252,244,0.97)'; ctx.fill();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = font(size);
  ctx.fillStyle = '#20242b';
  ctx.fillText(text, 256, y + h / 2 + 1);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(23, 23 * (128 / 512), 1);
  sprite.renderOrder = 34;
  return sprite;
}

const PRIORITY_COLOR = { 3: '#ff6a5a', 2: '#ffb020', 1: '#8fd3ff' };

// Short human bubble text for each message type (no raw fields / JSON).
function bubbleShort(m) {
  const c = m.content || {};
  switch (m.type) {
    case 'incident.new': return `New ${c.type} at ${c.site} (${c.id})`;
    case 'cfp': return `${c.support ? 'Support needed' : 'Bid request'}: ${c.incidentId} · ${c.site}`;
    case 'proposal': return `Bid ${c.incidentId} · utility ${c.utility}`;
    case 'award': return `You get ${c.incidentId}`;
    case 'award.accepted': return `Accepted ${c.incidentId}`;
    case 'refuse': return `Declined ${c.incidentId}`;
    case 'task.complete': return `${c.incidentId} resolved`;
    case 'task.failed': return `${c.incidentId} failed · need backup`;
    case 'resupply.request': return `Need ${c.amount} ${c.resource}`;
    case 'resupply.delivered': return `+${c.amount} ${c.resource} delivered`;
    case 'resupply.completed': return `Delivery ${c.reqId} done`;
    case 'road.blocked': return `${c.road} blocked`;
    case 'agent.failed': return 'Failure detected';
    case 'agent.recovered': return 'Back in service';
    case 'support.request': return `Need medical support at ${c.site}`;
    default: return m.type;
  }
}

// ---------------------------------------------------------------------------
// SceneView
// ---------------------------------------------------------------------------
export class SceneView {
  constructor(container, { onSelect, onSelectIncident } = {}) {
    this.container = container;
    this.onSelect = onSelect || (() => {});
    this.onSelectIncident = onSelectIncident || (() => {});
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x07111c);
    this.scene.fog = new THREE.Fog(0x07111c, 250, 520);

    this.camera = new THREE.PerspectiveCamera(34, container.clientWidth / container.clientHeight, 0.5, 900);
    this.cameraStart = new THREE.Vector3(50, 215, 250);
    this.cameraHome = new THREE.Vector3(50, 138, 176);
    this.camera.position.copy(this.cameraStart);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(50, 2, 50);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.maxPolarAngle = 1.25;
    this.controls.minDistance = 42;
    this.controls.maxDistance = 280;

    this.agentMeshes = new Map();
    this.incidentMeshes = new Map();
    this.roadMeshes = new Map();
    this.siteGroups = new Map();
    this.selectedId = null;
    this.sim = null;
    this.introT = 0;
    this.introDone = false;
    this.lastT = 0;
    this.selectedIncidentId = null;
    this.lastMsgId = 0;
    this.commLines = [];
    this.bubbles = [];
    this.vehicles = new Map();
    this.agentDisplay = new Map();
    this.truck = null;
    this.viewGoal = null;
    this.views = {
      overview: { pos: [50, 138, 176], tgt: [50, 2, 50] },
      street: { pos: [47, 44, 116], tgt: [49, 5, 54] },
      top: { pos: [50, 186, 66], tgt: [50, 0, 50] },
    };

    this.buildEnvironment();
    this.bindPointer();
    this.bindResize();
  }

  // -------------------------------------------------------------------------
  // static world
  // -------------------------------------------------------------------------
  buildEnvironment() {
    const { scene } = this;

    // Soft daylight
    scene.add(new THREE.HemisphereLight(0xfff6e6, 0x7f9a6a, 1.15));
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.0);
    sun.position.set(78, 120, 38);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -88;
    sun.shadow.camera.right = 88;
    sun.shadow.camera.top = 88;
    sun.shadow.camera.bottom = -88;
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 320;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.04;
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xbfd8ff, 0.45);
    fill.position.set(-70, 50, -60);
    scene.add(fill);

    // Dark outer table + grass lawn + town plaza
    const outer = new THREE.Mesh(
      new THREE.PlaneGeometry(500, 500),
      new THREE.MeshStandardMaterial({ color: 0x2a3531, roughness: 1 }),
    );
    outer.rotation.x = -Math.PI / 2;
    outer.position.set(50, -2.6, 50);
    outer.receiveShadow = true;
    scene.add(outer);

    const lawn = roundedSlab(122, 122, 15, 2.2, new THREE.MeshStandardMaterial({ color: 0x1a2535, roughness: 0.95 }));
    lawn.position.set(50, -2.2, 50);
    scene.add(lawn);

    // darker grass edge lip
    const lawnLip = roundedSlab(124, 124, 16, 0.5, new THREE.MeshStandardMaterial({ color: 0x6a9257, roughness: 0.95 }));
    lawnLip.position.set(50, -2.75, 50);
    scene.add(lawnLip);

    const plaza = roundedSlab(104, 104, 7, 0.34, new THREE.MeshStandardMaterial({ color: 0x0c1a29, roughness: 0.9 }));
    plaza.position.set(50, 0.02, 50);
    scene.add(plaza);
    // plaza rim
    const rim = roundedSlab(106, 106, 8, 0.28, new THREE.MeshStandardMaterial({ color: 0xc9b593, roughness: 0.9 }));
    rim.position.set(50, -0.1, 50);
    scene.add(rim);

    this.buildTrees();
    this.buildRoads();
    this.buildSites();
    this.buildFacilities();

    // selected-agent route
    this.routeLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    this.routeLine.visible = false;
    this.routeLine.renderOrder = 6;
    scene.add(this.routeLine);

    // supply truck (non-agent logistics vehicle driven by the coordinator)
    this.truck = makeVehicle('supply');
    this.truck.group.visible = false;
    scene.add(this.truck.group);
  }

  buildTrees() {
    const rand = seeded(7);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.9, flatShading: true });
    const leafMats = [0x4e8c4a, 0x62a55c, 0x74b56a].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, flatShading: true }));
    const treeGeoTrunk = new THREE.CylinderGeometry(0.32, 0.46, 2.0, 7);
    const leafGeo = new THREE.IcosahedronGeometry(2.0, 0);
    const leafGeo2 = new THREE.IcosahedronGeometry(1.4, 0);

    const addTree = (x, z, s = 1) => {
      const g = new THREE.Group();
      const trunk = new THREE.Mesh(treeGeoTrunk, trunkMat);
      trunk.position.y = 1.0; trunk.castShadow = true; g.add(trunk);
      const l1 = new THREE.Mesh(leafGeo, leafMats[Math.floor(rand() * leafMats.length)]);
      l1.position.set((rand() - 0.5) * 0.8, 3.0, (rand() - 0.5) * 0.8);
      l1.rotation.set(rand() * 3, rand() * 3, rand() * 3);
      l1.castShadow = true; g.add(l1);
      const l2 = new THREE.Mesh(leafGeo2, leafMats[Math.floor(rand() * leafMats.length)]);
      l2.position.set((rand() - 0.5) * 1.4, 4.3, (rand() - 0.5) * 1.4);
      l2.rotation.set(rand() * 3, rand() * 3, rand() * 3);
      l2.castShadow = false; g.add(l2);
      g.position.set(x, -0.05, z);
      g.scale.setScalar(s);
      this.scene.add(g);
    };

    // trees on the lawn strip around the town plaza
    const spots = [];
    for (let i = 0; i < 7; i++) {
      spots.push([4.5 + i * 15.2 + (rand() - 0.5) * 2, 3.6 + rand() * 2.2]);
      spots.push([4.5 + i * 15.2 + (rand() - 0.5) * 2, 96.4 - rand() * 2.2]);
      spots.push([3.6 + rand() * 2.2, 8 + i * 12.5 + (rand() - 0.5) * 2]);
      spots.push([96.4 - rand() * 2.2, 8 + i * 12.5 + (rand() - 0.5) * 2]);
    }
    for (const [x, z] of spots) {
      if (rand() < 0.78) addTree(x, z, 0.85 + rand() * 0.55);
    }
    // a few small bushes / rocks on the lawn corners
    const bushMat = new THREE.MeshStandardMaterial({ color: 0x6ba05c, roughness: 0.95, flatShading: true });
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x9aa39c, roughness: 0.95, flatShading: true });
    for (let i = 0; i < 10; i++) {
      const side = i % 4;
      const t = 0.18 + 0.64 * rand();
      const pos = side === 0 ? [4.2 + rand() * 1.5, 6 + t * 88] : side === 1 ? [95.8 - rand() * 1.5, 6 + t * 88] : side === 2 ? [6 + t * 88, 4.2 + rand() * 1.5] : [6 + t * 88, 95.8 - rand() * 1.5];
      const bush = new THREE.Mesh(i % 3 === 0 ? new THREE.IcosahedronGeometry(0.75, 0) : new THREE.IcosahedronGeometry(0.95, 0), i % 3 === 0 ? rockMat : bushMat);
      bush.position.set(pos[0], 0.3, pos[1]);
      bush.scale.y = 0.75;
      bush.castShadow = true;
      this.scene.add(bush);
    }
  }

  buildRoads() {
    const baseColor = new THREE.Color(0xd9c7a6);
    const blockColor = new THREE.Color(0xf07a5a);
    const dashMatBase = new THREE.MeshBasicMaterial({ color: 0xfff8e8, transparent: true, opacity: 0.75 });
    for (let i = 0; i < EDGES.length; i++) {
      const [a, b] = EDGES[i];
      const A = NODES[a], B = NODES[b];
      const dx = B.x - A.x, dz = B.z - A.z;
      const len = Math.hypot(dx, dz);
      const mid = new THREE.Vector3((A.x + B.x) / 2, 0, (A.z + B.z) / 2);
      const angle = Math.atan2(dx, dz);

      const mat = new THREE.MeshStandardMaterial({
        color: baseColor.clone(), roughness: 0.85, metalness: 0.05,
        emissive: new THREE.Color(0xff5a3a), emissiveIntensity: 0,
      });
      const road = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.12, len), mat);
      road.position.set(mid.x, BASE_Y + 0.03, mid.z);
      road.rotation.y = angle;
      road.receiveShadow = true;
      this.scene.add(road);

      // curbs
      const curbMat = new THREE.MeshStandardMaterial({ color: 0xc7b38f, roughness: 0.9 });
      for (const side of [-1, 1]) {
        const curb = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.18, len - 0.5), curbMat);
        curb.position.set(side * 1.95, BASE_Y + 0.05, 0);
        curb.receiveShadow = true;
        road.add(curb);
      }

      // dashes
      const dashMat = dashMatBase.clone();
      const dashGroup = new THREE.Group();
      const count = Math.max(2, Math.floor(len / 6));
      for (let d = 1; d < count; d++) {
        const p = d / count;
        const dash = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.06, 1.4), dashMat);
        dash.position.set(0, BASE_Y + 0.11, -len / 2 + len * p);
        dashGroup.add(dash);
      }
      dashGroup.position.set(mid.x, 0, mid.z);
      dashGroup.rotation.y = angle;
      this.scene.add(dashGroup);

      // road block barrier (visible only while blocked)
      const barrier = new THREE.Group();
      const barMat = new THREE.MeshStandardMaterial({ color: 0xf2c14e, roughness: 0.6 });
      const redMat = new THREE.MeshStandardMaterial({ color: 0xe2573f, roughness: 0.6 });
      for (const zz of [-0.7, 0.7]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.28, 0.26), barMat);
        post.position.set(0, BASE_Y + 1.05, zz);
        post.castShadow = true;
        barrier.add(post);
      }
      for (const xx of [-1.0, 1.0]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.2, 1.9), redMat);
        leg.position.set(xx, BASE_Y + 0.55, 0);
        leg.castShadow = true;
        barrier.add(leg);
      }
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.26, 10, 8), new THREE.MeshStandardMaterial({ color: 0xffe9a8, emissive: 0xff9f43, emissiveIntensity: 1.6 }));
      lamp.position.set(0, BASE_Y + 1.45, 0);
      barrier.add(lamp);
      barrier.position.set(mid.x, 0, mid.z);
      barrier.rotation.y = angle;
      barrier.visible = false;
      this.scene.add(barrier);

      this.roadMeshes.set(`${a}|${b}`, { mat, dashes: dashMat, baseColor, blockColor, barrier, lampMat: lamp.material });
    }

    // round junction pads
    const padMat = new THREE.MeshStandardMaterial({ color: 0xe8d9bd, roughness: 0.9 });
    for (const [, n] of Object.entries(NODES)) {
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(3.1, 3.1, 0.1, 24), padMat);
      pad.position.set(n.x, BASE_Y + 0.04, n.z);
      pad.receiveShadow = true;
      this.scene.add(pad);
    }
  }

  buildSites() {
    SITES.forEach((s, i) => {
      const g = new THREE.Group();
      g.position.set(s.x, BASE_Y, s.z);
      const H = siteHeight(i);
      const wallColor = PASTELS[i % PASTELS.length];
      const roofColor = ROOFS[i % ROOFS.length];
      const wallMat = new THREE.MeshStandardMaterial({ color: wallColor, roughness: 0.85, flatShading: true });
      const roofMat = new THREE.MeshStandardMaterial({ color: roofColor, roughness: 0.8, flatShading: true });
      const trimMat = new THREE.MeshStandardMaterial({ color: 0xfffaf0, roughness: 0.8 });
      const winMat = new THREE.MeshStandardMaterial({ color: 0xffe2a0, emissive: 0xffca6a, emissiveIntensity: 0.55, roughness: 0.4 });
      const doorMat = new THREE.MeshStandardMaterial({ color: 0x8a5f42, roughness: 0.8 });

      const body = new THREE.Mesh(new THREE.BoxGeometry(7.0, H, 7.0), wallMat);
      body.position.y = H / 2;
      body.castShadow = true;
      body.receiveShadow = true;
      g.add(body);
      // white base trim
      const trim = new THREE.Mesh(new THREE.BoxGeometry(7.25, 0.35, 7.25), trimMat);
      trim.position.y = 0.18;
      g.add(trim);

      // pitched roof (4-sided pyramid)
      const roof = new THREE.Mesh(new THREE.ConeGeometry(6.1, 2.9, 4), roofMat);
      roof.position.y = H + 1.45;
      roof.rotation.y = Math.PI / 4;
      roof.castShadow = true;
      g.add(roof);
      // roof ridge cap
      const cap = new THREE.Mesh(new THREE.ConeGeometry(1.1, 0.7, 4), trimMat);
      cap.position.y = H + 3.05;
      cap.rotation.y = Math.PI / 4;
      g.add(cap);

      // chimney
      const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.5, 0.7), new THREE.MeshStandardMaterial({ color: 0xb9805f, roughness: 0.85 }));
      chimney.position.set(1.7, H + 2.0, -1.3);
      chimney.castShadow = true;
      g.add(chimney);

      // windows + door on the front (+Z) face
      for (const xx of [-1.9, 1.9]) {
        const w = new THREE.Mesh(new THREE.BoxGeometry(1.25, 1.25, 0.14), winMat);
        w.position.set(xx, H * 0.58, 3.52);
        g.add(w);
        const frame = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.5, 0.1), trimMat);
        frame.position.set(xx, H * 0.58, 3.5);
        g.add(frame);
        const barV = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.25, 0.16), trimMat);
        barV.position.set(xx, H * 0.58, 3.53);
        g.add(barV);
        const barH = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.1, 0.16), trimMat);
        barH.position.set(xx, H * 0.58, 3.53);
        g.add(barH);
      }
      const door = new THREE.Mesh(new THREE.BoxGeometry(1.25, 2.0, 0.16), doorMat);
      door.position.set(0, 1.05, 3.53);
      g.add(door);
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshStandardMaterial({ color: 0xffd166, metalness: 0.6, roughness: 0.3 }));
      knob.position.set(0.38, 1.05, 3.64);
      g.add(knob);

      // side windows (both sides)
      for (const side of [-1, 1]) {
        for (const zz of [-1.8, 0.4]) {
          const w = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.1, 1.1), winMat);
          w.position.set(side * 3.52, H * 0.58, zz);
          g.add(w);
          const frame = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.32, 1.32), trimMat);
          frame.position.set(side * 3.5, H * 0.58, zz);
          g.add(frame);
        }
      }

      // flower box by the door (tiny cozy detail)
      const box = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.35, 0.45), new THREE.MeshStandardMaterial({ color: 0xa9714d, roughness: 0.85 }));
      box.position.set(2.4, 0.65, 3.72);
      g.add(box);
      const bloom = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 0), new THREE.MeshStandardMaterial({ color: 0xe98c8c, roughness: 0.9, flatShading: true }));
      bloom.position.set(2.4, 1.0, 3.72);
      bloom.scale.set(1.4, 0.7, 0.6);
      g.add(bloom);

      const kind = s.type === 'fire' ? 'Fire risk' : s.type === 'rescue' ? 'Rescue site' : 'Medical site';
      const label = makeBadge(s.name, `${s.id} · ${kind}`, { scale: 7.0, titleSize: 44, subSize: 24 });
      label.position.set(0, H + 6.4, 0);
      g.add(label);
      this.scene.add(g);
      g.userData.siteId = s.id;
      this.siteGroups.set(s.id, g);
    });
  }

  buildFacilities() {
    for (const f of FACILITIES) {
      const g = new THREE.Group();
      g.position.set(f.x, BASE_Y, f.z);
      let ringColor = 0x4cc9f0;

      if (f.kind === 'hydrant') {
        const bodyMat = new THREE.MeshStandardMaterial({ color: 0x3f8fd6, roughness: 0.5, metalness: 0.25, flatShading: true });
        const capMat = new THREE.MeshStandardMaterial({ color: 0x6fb6f0, roughness: 0.45, metalness: 0.25, flatShading: true });
        const base = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.35, 0.28, 16), new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.8 }));
        base.position.y = 0.14; base.castShadow = true; g.add(base);
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.72, 1.55, 14), bodyMat);
        body.position.y = 1.05; body.castShadow = true; g.add(body);
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.62, 16, 12), capMat);
        cap.position.y = 1.95; cap.castShadow = true; g.add(cap);
        const nut = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.32, 6), capMat);
        nut.position.y = 2.5; g.add(nut);
        for (const side of [-1, 1]) {
          const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.55, 10), bodyMat);
          nozzle.rotation.z = Math.PI / 2;
          nozzle.position.set(side * 0.85, 1.25, 0);
          nozzle.castShadow = true;
          g.add(nozzle);
          const capN = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.14, 10), capMat);
          capN.rotation.z = Math.PI / 2;
          capN.position.set(side * 1.15, 1.25, 0);
          g.add(capN);
        }
        ringColor = 0x4cc9f0;
      } else if (f.kind === 'command') {
        const base = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 3.0, 0.9, 20), new THREE.MeshStandardMaterial({ color: 0xf3e6c8, roughness: 0.8 }));
        base.position.y = 0.45; base.castShadow = true; base.receiveShadow = true; g.add(base);
        const body = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.3, 3.6, 20), new THREE.MeshStandardMaterial({ color: 0xffcf6b, roughness: 0.75, flatShading: true }));
        body.position.y = 2.7; body.castShadow = true; g.add(body);
        const roof = new THREE.Mesh(new THREE.ConeGeometry(3.1, 2.1, 14), new THREE.MeshStandardMaterial({ color: 0xe07a4a, roughness: 0.8, flatShading: true }));
        roof.position.y = 5.5; roof.castShadow = true; g.add(roof);
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6), new THREE.MeshStandardMaterial({ color: 0x5c5348 }));
        mast.position.y = 7.5; g.add(mast);
        const orbMat = new THREE.MeshStandardMaterial({ color: 0xfff1b8, emissive: 0xffb020, emissiveIntensity: 1.8 });
        const orb = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 10), orbMat);
        orb.position.y = 8.9; g.add(orb);
        g.userData.orbMat = orbMat;
        // door + windows
        const door = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.7, 0.12), new THREE.MeshStandardMaterial({ color: 0x7a5a44 }));
        door.position.set(0, 1.3, 2.24); g.add(door);
        for (const ang of [0.9, -0.9]) {
          const w = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.1), new THREE.MeshStandardMaterial({ color: 0xffe2a0, emissive: 0xffca6a, emissiveIntensity: 0.6 }));
          w.position.set(Math.sin(ang) * 2.12, 3.0, Math.cos(ang) * 2.12);
          w.rotation.y = ang;
          g.add(w);
        }
        ringColor = 0xffd166;
      } else if (f.kind === 'depot') {
        // supply crates + purple canopy
        const woodMat = new THREE.MeshStandardMaterial({ color: 0xc08a5a, roughness: 0.85, flatShading: true });
        const woodDark = new THREE.MeshStandardMaterial({ color: 0xa06f45, roughness: 0.85, flatShading: true });
        const cratePos = [[-1.2, 0.6, 0.4], [0.6, 0.6, -0.7], [-0.6, 1.65, -0.2]];
        cratePos.forEach(([x, y, z], idx) => {
          const c = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.15, 1.5), idx === 2 ? woodDark : woodMat);
          c.position.set(x, y, z);
          c.rotation.y = (idx - 1) * 0.25;
          c.castShadow = true; c.receiveShadow = true;
          g.add(c);
        });
        // awning posts + roof
        const postMat = new THREE.MeshStandardMaterial({ color: 0x6b5b4a, roughness: 0.85 });
        for (const [px, pz] of [[-1.9, -1.8], [1.9, -1.8], [-1.9, 1.8], [1.9, 1.8]]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.3, 0.22), postMat);
          post.position.set(px, 1.65, pz);
          post.castShadow = true;
          g.add(post);
        }
        const awning = new THREE.Mesh(new THREE.ConeGeometry(3.5, 1.5, 4), new THREE.MeshStandardMaterial({ color: 0x9c7be0, roughness: 0.8, flatShading: true }));
        awning.position.y = 4.05;
        awning.rotation.y = Math.PI / 4;
        awning.castShadow = true;
        g.add(awning);
        const sign = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.8, 0.12), new THREE.MeshStandardMaterial({ color: 0xb388ff, emissive: 0x7b4dff, emissiveIntensity: 0.8 }));
        sign.position.set(0, 3.0, 2.05);
        g.add(sign);
        ringColor = 0xb388ff;
      } else if (f.kind === 'station') {
        // fire station: red-roofed garage with two bay doors
        const body = new THREE.Mesh(new THREE.BoxGeometry(5.2, 3.0, 4.0), new THREE.MeshStandardMaterial({ color: 0xf2e6d2, roughness: 0.85, flatShading: true }));
        body.position.y = 1.5; body.castShadow = true; body.receiveShadow = true; g.add(body);
        const roof = new THREE.Mesh(new THREE.ConeGeometry(4.5, 1.7, 4), new THREE.MeshStandardMaterial({ color: 0xc85545, roughness: 0.8, flatShading: true }));
        roof.position.y = 3.85; roof.rotation.y = Math.PI / 4; roof.castShadow = true; g.add(roof);
        for (const dx of [-1.2, 1.2]) {
          const bay = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.9, 0.14), new THREE.MeshStandardMaterial({ color: 0x8f3b32, roughness: 0.7 }));
          bay.position.set(dx, 1.0, 2.02); g.add(bay);
        }
        const sign = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.5, 0.14), new THREE.MeshStandardMaterial({ color: 0xd9483b, emissive: 0x7a1f16, emissiveIntensity: 0.5 }));
        sign.position.set(0, 2.55, 2.04); g.add(sign);
        ringColor = 0xff5a36;
      } else {
        // medical store: white clinic with green cross
        const body = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.9, 4.2), new THREE.MeshStandardMaterial({ color: 0xf2f7ef, roughness: 0.85, flatShading: true }));
        body.position.y = 1.45; body.castShadow = true; g.add(body);
        const roof = new THREE.Mesh(new THREE.ConeGeometry(3.6, 1.7, 4), new THREE.MeshStandardMaterial({ color: 0x4f9f7c, roughness: 0.8, flatShading: true }));
        roof.position.y = 3.75; roof.rotation.y = Math.PI / 4; roof.castShadow = true; g.add(roof);
        const crossMat = new THREE.MeshStandardMaterial({ color: 0x3ddc97, emissive: 0x1f9f68, emissiveIntensity: 0.9, roughness: 0.5 });
        const c1 = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.42, 0.42), crossMat); c1.position.set(0, 2.1, 2.2); g.add(c1);
        const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 1.5), crossMat); c2.position.set(0, 2.1, 2.2); g.add(c2);
        const door = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.7, 0.12), new THREE.MeshStandardMaterial({ color: 0x9ab0a6 }));
        door.position.set(0, 0.95, 2.12); g.add(door);
        const win = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.9, 0.1), new THREE.MeshStandardMaterial({ color: 0xffe2a0, emissive: 0xffca6a, emissiveIntensity: 0.55 }));
        win.position.set(-1.35, 1.75, 2.12); g.add(win);
        ringColor = 0x3ddc97;
      }

      g.userData.ringMat = new THREE.MeshBasicMaterial({ color: ringColor, transparent: true, opacity: 0.28, side: THREE.DoubleSide });
      const ring = new THREE.Mesh(new THREE.RingGeometry(4.5, 4.9, 36), g.userData.ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.06;
      g.add(ring);

      const sub = f.kind === 'hydrant' ? 'Hydrant' : f.kind === 'command' ? 'Command' : f.kind === 'depot' ? 'Logistics' : f.kind === 'station' ? 'Fire station' : 'Medical';
      const label = makeBadge(f.name, sub, { scale: 5.8, titleSize: 40, subSize: 23 });
      label.position.set(0, f.kind === 'hydrant' ? 4.6 : f.kind === 'command' ? 10.4 : 6.8, 0);
      g.add(label);
      this.scene.add(g);
    }
  }

  // -------------------------------------------------------------------------
  // agents — chibi low-poly characters with role gear and name badges
  // -------------------------------------------------------------------------
  ensureAgent(agent) {
    let entry = this.agentMeshes.get(agent.id);
    if (entry) return entry;
    const roleColor = new THREE.Color(ROLE_SPECS[agent.role].color);
    const isCoord = agent.role === 'coordinator';
    const group = new THREE.Group();
    group.userData.agentId = agent.id;

    const bodyMat = new THREE.MeshStandardMaterial({ color: roleColor, roughness: 0.62, metalness: 0.05, flatShading: true, emissive: roleColor, emissiveIntensity: 0.12 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xf2d0ad, roughness: 0.7 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xfff6e8, roughness: 0.5, emissive: roleColor, emissiveIntensity: 1.0 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: 0x36425c, roughness: 0.8, flatShading: true });
    const shoeMat = new THREE.MeshStandardMaterial({ color: 0x2a3247, roughness: 0.8 });
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x2b2f38, roughness: 0.5 });

    const floaty = new THREE.Group();
    floaty.userData.agentId = agent.id;
    group.add(floaty);

    const addMesh = (parent, geo, mat, x, y, z) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.userData.agentId = agent.id;
      parent.add(m);
      return m;
    };

    // legs (pivot at hip)
    const legGeo = new THREE.CapsuleGeometry(0.21, 0.5, 5, 10);
    const legL = new THREE.Group();
    legL.position.set(0.3, 1.12, 0);
    addMesh(legL, legGeo, pantsMat, 0, -0.45, 0);
    addMesh(legL, new THREE.BoxGeometry(0.4, 0.2, 0.62), shoeMat, 0, -0.9, 0.12);
    floaty.add(legL);
    const legR = new THREE.Group();
    legR.position.set(-0.3, 1.12, 0);
    addMesh(legR, legGeo, pantsMat, 0, -0.45, 0);
    addMesh(legR, new THREE.BoxGeometry(0.4, 0.2, 0.62), shoeMat, 0, -0.9, 0.12);
    floaty.add(legR);

    // torso (chibi: short and round)
    addMesh(floaty, new THREE.CylinderGeometry(0.52, 0.66, 0.9, 16), bodyMat, 0, 1.72, 0);
    addMesh(floaty, new THREE.SphereGeometry(0.6, 14, 10), bodyMat, 0, 1.24, 0);
    addMesh(floaty, new THREE.CylinderGeometry(0.57, 0.6, 0.16, 16), accentMat, 0, 1.8, 0);

    // arms (pivot at shoulder)
    const armGeo = new THREE.CapsuleGeometry(0.18, 0.5, 5, 10);
    const armL = new THREE.Group();
    armL.position.set(0.72, 2.02, 0);
    addMesh(armL, armGeo, bodyMat, 0, -0.4, 0);
    addMesh(armL, new THREE.SphereGeometry(0.19, 10, 8), headMat, 0, -0.84, 0);
    armL.rotation.z = 0.14;
    floaty.add(armL);
    const armR = new THREE.Group();
    armR.position.set(-0.72, 2.02, 0);
    addMesh(armR, armGeo, bodyMat, 0, -0.4, 0);
    addMesh(armR, new THREE.SphereGeometry(0.19, 10, 8), headMat, 0, -0.84, 0);
    armR.rotation.z = -0.14;
    floaty.add(armR);

    // big head + cap/helmet + face on the front (+Z)
    const head = addMesh(floaty, new THREE.SphereGeometry(0.66, 20, 16), headMat, 0, 2.85, 0);
    const cap = addMesh(floaty, new THREE.SphereGeometry(0.72, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.58), bodyMat, 0, 2.96, 0);
    cap.scale.y = 0.9;
    addMesh(floaty, new THREE.CylinderGeometry(0.8, 0.86, 0.1, 20), bodyMat, 0, 2.94, 0.08);
    // face
    for (const ex of [-0.22, 0.22]) {
      const eye = addMesh(floaty, new THREE.SphereGeometry(0.075, 8, 8), eyeMat, ex, 2.9, 0.6);
      eye.castShadow = false;
    }
    const stripe = addMesh(floaty, new THREE.BoxGeometry(0.42, 0.14, 0.12), accentMat, 0, 3.25, 0.62);
    stripe.scale.z = 0.5;

    // role equipment on the back (-Z)
    let orbit = null;
    if (agent.role === 'firefighter') {
      addMesh(floaty, new THREE.CylinderGeometry(0.33, 0.33, 0.9, 12), new THREE.MeshStandardMaterial({ color: 0xffb020, roughness: 0.55, flatShading: true }), 0, 1.9, -0.62);
      addMesh(floaty, new THREE.CylinderGeometry(0.35, 0.35, 0.12, 12), accentMat, 0, 2.22, -0.62);
    } else if (agent.role === 'rescue') {
      addMesh(floaty, new THREE.BoxGeometry(0.68, 0.78, 0.32), pantsMat, 0, 1.88, -0.6);
      addMesh(floaty, new THREE.BoxGeometry(0.7, 0.12, 0.34), accentMat, 0, 2.14, -0.6);
    } else if (agent.role === 'medical') {
      addMesh(floaty, new THREE.BoxGeometry(0.62, 0.62, 0.28), new THREE.MeshStandardMaterial({ color: 0xf8faf6, roughness: 0.6 }), 0, 1.9, -0.6);
      const gMat = new THREE.MeshStandardMaterial({ color: 0x3ddc97, emissive: 0x3ddc97, emissiveIntensity: 1.0 });
      addMesh(floaty, new THREE.BoxGeometry(0.34, 0.1, 0.06), gMat, 0, 1.9, -0.76);
      addMesh(floaty, new THREE.BoxGeometry(0.1, 0.34, 0.06), gMat, 0, 1.9, -0.76);
    } else if (agent.role === 'logistics') {
      addMesh(floaty, new THREE.BoxGeometry(0.8, 0.72, 0.46), new THREE.MeshStandardMaterial({ color: 0xc08a5a, roughness: 0.85, flatShading: true }), 0, 1.86, -0.66);
      addMesh(floaty, new THREE.BoxGeometry(0.82, 0.1, 0.48), accentMat, 0, 2.16, -0.66);
    } else {
      orbit = addMesh(floaty, new THREE.TorusGeometry(1.15, 0.07, 8, 40), accentMat, 0, 1.9, 0);
      orbit.rotation.x = Math.PI / 2;
      addMesh(floaty, new THREE.CylinderGeometry(0.035, 0.035, 0.7, 6), accentMat, 0.22, 3.55, 0);
      const lamp = addMesh(floaty, new THREE.SphereGeometry(0.12, 10, 8), new THREE.MeshStandardMaterial({ color: 0xfff0b0, emissive: 0xffb020, emissiveIntensity: 2.0 }), 0.22, 3.98, 0);
      lamp.castShadow = false;
    }

    // round base + soft contact shadow
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(1.15, 1.3, 0.14, 24),
      new THREE.MeshStandardMaterial({ color: roleColor, roughness: 0.8, flatShading: true }),
    );
    base.position.y = 0.08;
    group.add(base);
    const contact = new THREE.Mesh(
      new THREE.CircleGeometry(1.5, 24),
      new THREE.MeshBasicMaterial({ color: 0x28322c, transparent: true, opacity: 0.28, depthWrite: false }),
    );
    contact.rotation.x = -Math.PI / 2;
    contact.position.y = 0.02;
    group.add(contact);

    // selection ring
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.95, 0.08, 10, 48),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.2;
    ring.visible = false;
    group.add(ring);

    // name badge
    const label = makeBadge(agent.id, agent.name, { scale: 6.6, titleSize: 54, subSize: 26, dotColor: `#${roleColor.getHexString()}` });
    label.position.set(0, 5.55, 0);
    group.add(label);

    // resource bar (billboarded)
    const bar = new THREE.Group();
    const barBg = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 0.34), new THREE.MeshBasicMaterial({ color: 0x1c2420, transparent: true, opacity: 0.88 }));
    const barFill = new THREE.Mesh(new THREE.PlaneGeometry(2.34, 0.2), new THREE.MeshBasicMaterial({ color: 0x3ddc97 }));
    barFill.position.z = 0.01;
    bar.add(barBg, barFill);
    bar.position.set(0, 4.6, 0);
    bar.visible = agent.role === 'firefighter' || agent.role === 'medical';
    group.add(bar);

    group.scale.setScalar(1.55);
    this.scene.add(group);
    entry = {
      group, floaty, bodyMat, headMat, accentMat, label, bar, barFill, ring, roleColor, isCoord,
      armL, armR, legL, legR, orbit, head,
      phase: Math.random() * 6, yaw: agent.heading || 0, walkPhase: 0,
    };
    this.agentMeshes.set(agent.id, entry);
    return entry;
  }

  // -------------------------------------------------------------------------
  // incidents — rooftop hazard markers
  // -------------------------------------------------------------------------
  ensureIncident(inc) {
    let entry = this.incidentMeshes.get(inc.id);
    if (entry) return entry;
    const typeColor = inc.type === 'fire' ? 0xff7a1f : inc.type === 'rescue' ? 0x4cc9f0 : 0x3ddc97;
    const group = new THREE.Group();
    group.position.set(inc.x, siteRoofY(inc.siteId), inc.z);
    group.userData.incidentId = inc.id;

    const marker = new THREE.Group();
    const parts = {};

    if (inc.type === 'fire') {
      const flameMat = (c, e) => new THREE.MeshStandardMaterial({ color: c, emissive: e, emissiveIntensity: 2.2, roughness: 0.45, flatShading: true });
      const f1 = new THREE.Mesh(new THREE.ConeGeometry(1.7, 3.4, 7), flameMat(0xff5a1f, 0xff4500));
      f1.position.y = 1.9;
      const f2 = new THREE.Mesh(new THREE.ConeGeometry(1.2, 2.7, 7), flameMat(0xff9a2f, 0xff8000));
      f2.position.set(0.38, 2.1, 0.24);
      const f3 = new THREE.Mesh(new THREE.ConeGeometry(0.8, 1.9, 7), flameMat(0xffd95a, 0xffc400));
      f3.position.set(-0.24, 1.65, -0.15);
      parts.flames = [f1, f2, f3];
      marker.add(f1, f2, f3);

      const N = 30;
      const positions = new Float32Array(N * 3);
      const seeds = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) {
        seeds[i * 3] = (Math.random() - 0.5) * 3.2;
        seeds[i * 3 + 1] = Math.random();
        seeds[i * 3 + 2] = (Math.random() - 0.5) * 3.2;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const embers = new THREE.Points(geo, new THREE.PointsMaterial({
        color: 0xffc266, size: 0.3, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      marker.add(embers);
      parts.embers = embers; parts.emberSeeds = seeds; parts.emberN = N;

      parts.smoke = [];
      for (let i = 0; i < 3; i++) {
        const s = new THREE.Mesh(new THREE.IcosahedronGeometry(0.95, 0), new THREE.MeshBasicMaterial({ color: 0xd8d5cf, transparent: true, opacity: 0.22, depthWrite: false }));
        s.position.set((i - 1) * 0.5, 4.2 + i * 0.8, (i - 1) * 0.3);
        marker.add(s);
        parts.smoke.push(s);
      }
      const light = new THREE.PointLight(0xff9a4a, 18, 16, 1.8);
      light.position.y = 2.6;
      marker.add(light);
      parts.light = light;
    } else if (inc.type === 'rescue') {
      const rubbleMat = new THREE.MeshStandardMaterial({ color: 0xb7bcc4, roughness: 0.9, flatShading: true });
      const rubbleMat2 = new THREE.MeshStandardMaterial({ color: 0x9aa2ae, roughness: 0.9, flatShading: true });
      const r1 = new THREE.Mesh(new THREE.BoxGeometry(2.3, 1.1, 2.3), rubbleMat);
      r1.position.y = 0.6; r1.rotation.y = 0.35;
      const r2 = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.95, 1.5), rubbleMat2);
      r2.position.set(0.75, 1.45, -0.45); r2.rotation.y = -0.5; r2.rotation.z = 0.15;
      const r3 = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.65, 1.1), rubbleMat);
      r3.position.set(-0.85, 1.25, 0.65); r3.rotation.y = 0.9; r3.rotation.x = 0.2;
      [r1, r2, r3].forEach((m) => { m.castShadow = true; marker.add(m); });
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.42, 14, 10), new THREE.MeshStandardMaterial({ color: 0x9fe6ff, emissive: 0x2ea8d8, emissiveIntensity: 2.0 }));
      beacon.position.y = 2.5;
      marker.add(beacon);
      parts.beacon = beacon;
    } else {
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.25, 0.5, 16), new THREE.MeshStandardMaterial({ color: 0xe9f3ec, roughness: 0.7, flatShading: true }));
      ped.position.y = 0.32; marker.add(ped);
      const crossMat = new THREE.MeshStandardMaterial({ color: 0xbfffe6, emissive: 0x3ddc97, emissiveIntensity: 2.0, roughness: 0.45, flatShading: true });
      const c1 = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.62, 0.72), crossMat); c1.position.y = 2.0;
      const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.62, 2.0), crossMat); c2.position.y = 2.0;
      c1.castShadow = true; c2.castShadow = true;
      marker.add(c1, c2);
      parts.cross = [c1, c2];
    }
    group.add(marker);

    // soft light beam
    const beamMat = new THREE.MeshBasicMaterial({
      color: typeColor, transparent: true, opacity: 0.09, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.8, 22, 12, 1, true), beamMat);
    beam.position.y = 11;
    group.add(beam);

    // pulsing rings + progress arc on the roof
    const ringMat = new THREE.MeshBasicMaterial({ color: typeColor, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.65, 3.0, 44), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    group.add(ring);
    const ring2Mat = new THREE.MeshBasicMaterial({ color: typeColor, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false });
    const ring2 = new THREE.Mesh(new THREE.RingGeometry(3.5, 3.75, 44), ring2Mat);
    ring2.rotation.x = -Math.PI / 2;
    ring2.position.y = 0.05;
    group.add(ring2);

    const progMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false });
    const progArc = new THREE.Mesh(new THREE.RingGeometry(3.12, 3.46, 48, 1, 0, 0.001), progMat);
    progArc.rotation.x = -Math.PI / 2;
    progArc.position.y = 0.09;
    group.add(progArc);

    const label = makeBadge(inc.id, 'severity', { scale: 5.6, titleSize: 50, subSize: 26 });
    label.position.set(0, 6.6, 0);
    group.add(label);

    this.scene.add(group);
    entry = { group, marker, parts, ringMat, ring2Mat, ring, ring2, beamMat, beam, progArc, progMat, progQ: -1, label, type: inc.type };
    this.incidentMeshes.set(inc.id, entry);
    return entry;
  }

  // -------------------------------------------------------------------------
  // pointer + resize
  // -------------------------------------------------------------------------
  bindPointer() {
    const dom = this.renderer.domElement;
    let downX = 0, downY = 0;
    dom.addEventListener('pointerdown', (e) => { downX = e.clientX; downY = e.clientY; });
    dom.addEventListener('pointerup', (e) => {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      this.pick(e);
    });
    dom.addEventListener('pointermove', (e) => {
      dom.style.cursor = this.pick(e, true) ? 'pointer' : 'grab';
    });
  }

  pick(e, silent = false) {
    const dom = this.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    const mouse = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster = this.raycaster || new THREE.Raycaster();
    this.raycaster.setFromCamera(mouse, this.camera);
    const groups = [...this.agentMeshes.values()].map((a) => a.group);
    let hits = this.raycaster.intersectObjects(groups, true);
    if (hits.length) {
      let obj = hits[0].object;
      while (obj && !obj.userData.agentId) obj = obj.parent;
      if (obj && obj.userData.agentId) {
        if (!silent) this.onSelect(obj.userData.agentId);
        return true;
      }
    }
    const incGroups = [...this.incidentMeshes.values()].map((i) => i.group);
    hits = this.raycaster.intersectObjects(incGroups, true);
    if (hits.length) {
      let obj = hits[0].object;
      while (obj && !obj.userData.incidentId) obj = obj.parent;
      if (obj && obj.userData.incidentId) {
        if (!silent) this.onSelectIncident(obj.userData.incidentId);
        return true;
      }
    }
    return false;
  }

  bindResize() {
    const resize = () => {
      const w = this.container.clientWidth, h = this.container.clientHeight;
      if (!w || !h) return;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', resize);
    if (window.ResizeObserver) new ResizeObserver(resize).observe(this.container);
  }

  setSelected(id) {
    this.selectedId = id;
  }

  setSelectedIncident(id) {
    this.selectedIncidentId = id;
  }

  // Camera views (overview / street / top-down) animate smoothly to their target.
  setView(name) {
    const v = this.views[name];
    if (!v) return;
    this.introDone = true;
    this.viewGoal = { pos: new THREE.Vector3(...v.pos), tgt: new THREE.Vector3(...v.tgt) };
  }

  // Clear transient communication effects (called on Reset).
  resetFX() {
    for (const fx of this.commLines) { this.scene.remove(fx.line); fx.line.geometry.dispose(); fx.line.material.dispose(); }
    for (const fx of this.bubbles) { this.scene.remove(fx.sprite); fx.sprite.material.map?.dispose(); fx.sprite.material.dispose(); }
    this.commLines = [];
    this.bubbles = [];
    this.lastMsgId = 0;
    for (const v of this.vehicles.values()) this.scene.remove(v.group);
    this.vehicles.clear();
  }

  // -------------------------------------------------------------------------
  // sync with simulation state
  // -------------------------------------------------------------------------
  sync(sim, realTime) {
    this.sim = sim;
    const t = realTime ?? performance.now() / 1000;
    const dt = Math.min(0.05, Math.max(0.001, t - (this.lastT || t)));
    this.lastT = t;

    // roads + barriers
    for (const e of sim.edges) {
      const r = this.roadMeshes.get(e.id);
      if (!r) continue;
      if (e.blocked) {
        const pulse = 0.6 + 0.4 * Math.sin(t * 5);
        r.mat.color.copy(r.baseColor).lerp(r.blockColor, 0.85);
        r.mat.emissive.setHex(0xff5a3a);
        r.mat.emissiveIntensity = 0.25 + 0.35 * pulse;
        r.dashes.opacity = 0.2;
        r.barrier.visible = true;
        r.lampMat.emissiveIntensity = 1.0 + pulse * 1.4;
      } else {
        r.mat.color.copy(r.baseColor);
        r.mat.emissiveIntensity = 0;
        r.dashes.opacity = 0.75;
        r.barrier.visible = false;
      }
    }

    // site activity rings / command orb
    for (const [siteId, g] of this.siteGroups) {
      const active = sim.incidents.some((i) => i.siteId === siteId && i.status !== 'completed');
      g.position.y = BASE_Y + (active ? 0 : 0);
      const label = g.children.find((c) => c.isSprite);
      if (label) label.material.opacity = 1;
    }
    const orb = this.scene.children.find((c) => c.userData && c.userData.orbMat);
    if (orb) orb.userData.orbMat.emissiveIntensity = 1.2 + 0.9 * Math.sin(t * 3);

    // agents
    const seen = new Set();
    for (const a of sim.agents) {
      seen.add(a.id);
      const entry = this.ensureAgent(a);

      // Keep characters outside building footprints: an incident sits at the building centre,
      // so the responder stands at the nearest wall and turns to face the site.
      let vx = a.pos.x, vz = a.pos.z;
      let pushedToSite = null;
      for (const s of SITES) {
        const dx = vx - s.x, dz = vz - s.z;
        const d = Math.hypot(dx, dz);
        const R = 4.85;
        if (d < R) {
          if (d < 0.05) { vx = s.x; vz = s.z + R; } else { vx = s.x + (dx / d) * R; vz = s.z + (dz / d) * R; }
          pushedToSite = s;
          break;
        }
      }
      entry.group.position.set(vx, BASE_Y, vz);
      this.agentDisplay.set(a.id, { x: vx, z: vz });

      // ---- facing: turn the body toward the path point or the target it is working on ----
      let desiredYaw = entry.yaw;
      const workingStates = a.state === 'working' || a.state === 'waiting_resupply' || a.state === 'refilling' || a.state === 'refill_wait' || a.state === 'restocking';
      const taskInc = a.taskId ? sim.incidents.find((i) => i.id === a.taskId && i.status !== 'completed') : null;
      if (entry.isCoord) {
        desiredYaw = Math.atan2(50 - vx, 50 - vz);
      } else if (a.state === 'en_route' && a.path && a.path.length) {
        const p = a.path[0];
        desiredYaw = Math.atan2(p.x - vx, p.z - vz);
      } else if ((a.state === 'working' || a.state === 'waiting_resupply') && (taskInc || pushedToSite)) {
        const tx = taskInc ? taskInc.x : pushedToSite.x;
        const tz = taskInc ? taskInc.z : pushedToSite.z;
        desiredYaw = Math.atan2(tx - vx, tz - vz);
      } else if ((workingStates || a.state === 'idle') && a.target) {
        const dx = a.target.x - vx, dz = a.target.z - vz;
        if (Math.hypot(dx, dz) > 0.25) desiredYaw = Math.atan2(dx, dz);
      }
      entry.yaw = lerpAngle(entry.yaw, desiredYaw, dt * 9);
      entry.group.rotation.y = entry.yaw;
      entry.ring.visible = this.selectedId === a.id;
      entry.ring.rotation.z = t * 1.2;

      // ---- pose and movement animation ----
      const dead = a.state === 'failed' || a.state === 'disabled';
      const moving = a.state === 'en_route' && a.path && a.path.length > 0 && !dead;
      let bob = 0;
      let tilt = 0;
      if (dead) {
        tilt = a.state === 'failed' ? 1.3 : 0.4;
        entry.walkPhase = 0;
      } else if (moving) {
        entry.walkPhase += dt * 13;
        bob = Math.abs(Math.sin(entry.walkPhase)) * 0.09;
      } else if (a.state === 'working' || a.state === 'restocking' || a.state === 'refilling') {
        bob = Math.sin(t * 5 + entry.phase) * 0.03;
      } else {
        bob = Math.sin(t * 1.8 + entry.phase) * 0.03;
        entry.walkPhase = 0;
      }
      entry.floaty.position.y = entry.isCoord ? 0.6 + Math.sin(t * 1.8) * 0.16 : bob;
      entry.floaty.rotation.z += (tilt - entry.floaty.rotation.z) * Math.min(1, dt * 6);
      if (entry.isCoord) entry.orbit.rotation.z = t * 1.4;

      const swing = moving ? Math.sin(entry.walkPhase) * 0.66 : 0;
      const armSwing = moving ? Math.sin(entry.walkPhase) * 0.48 : 0;
      entry.legL.rotation.x = swing;
      entry.legR.rotation.x = -swing;
      let armLTarget = -armSwing;
      let armRTarget = armSwing;
      if (!dead && a.state === 'working') {
        const tool = Math.sin(t * 8 + entry.phase);
        armLTarget = -1.15 + tool * 0.32;
        armRTarget = -1.25 - tool * 0.32;
      } else if (!dead && (a.state === 'refilling' || a.state === 'restocking')) {
        armLTarget = -0.85;
        armRTarget = -0.95 + Math.sin(t * 6 + entry.phase) * 0.12;
      } else if (!dead && a.state === 'waiting_resupply') {
        armLTarget = -0.35;
        armRTarget = -0.35;
      } else if (dead) {
        armLTarget = 0.2;
        armRTarget = -0.35;
      }
      entry.armL.rotation.x += (armLTarget - entry.armL.rotation.x) * Math.min(1, dt * 10);
      entry.armR.rotation.x += (armRTarget - entry.armR.rotation.x) * Math.min(1, dt * 10);

      // ---- colours / emissive feedback per state ----
      let bodyColor = entry.roleColor.clone();
      let emissive = entry.roleColor.clone();
      let intensity = 0.12;
      let accentIntensity = 0.9;
      if (a.state === 'failed') {
        bodyColor = new THREE.Color(0x767c85);
        emissive = new THREE.Color(0x000000);
        intensity = 0;
        accentIntensity = 0.05;
      } else if (a.state === 'disabled') {
        bodyColor = new THREE.Color(0xb08a20);
        emissive = new THREE.Color(0xffb020);
        intensity = Math.sin(t * 7) > 0 ? 0.8 : 0.12;
        accentIntensity = 0.25;
      } else if (a.state === 'working') {
        intensity = 0.32 + 0.22 * Math.sin(t * 6 + entry.phase);
        accentIntensity = 1.6 + Math.sin(t * 6) * 0.4;
      } else if (a.state === 'en_route') {
        intensity = 0.22;
      } else if (a.state === 'refilling' || a.state === 'refill_wait' || a.state === 'restocking' || a.state === 'waiting_resupply') {
        intensity = 0.25 + 0.15 * Math.sin(t * 4 + entry.phase);
      } else {
        intensity = 0.08;
        accentIntensity = 0.55;
      }
      entry.bodyMat.color.copy(bodyColor);
      entry.bodyMat.emissive.copy(emissive);
      entry.bodyMat.emissiveIntensity = intensity;
      entry.headMat.color.set(a.state === 'failed' ? 0x9aa0a8 : 0xf2d0ad);
      entry.accentMat.emissiveIntensity = accentIntensity;

      if (entry.bar.visible) {
        const frac = a.role === 'firefighter' ? a.water / 100 : a.supplies / 8;
        entry.barFill.scale.x = Math.max(0.03, frac);
        entry.barFill.position.x = -1.17 * (1 - frac);
        entry.barFill.material.color.setHex(frac > 0.35 ? 0x3ddc97 : frac > 0.15 ? 0xffb020 : 0xff5a5a);
        if (!this._barQ) this._barQ = new THREE.Quaternion();
        this._barQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -entry.group.rotation.y);
        entry.bar.quaternion.copy(this._barQ).multiply(this.camera.quaternion);
      }
      entry.label.material.opacity = dead ? 0.5 : 1;

      // ---- vehicle: agents ride their fire truck / rescue vehicle / ambulance on the roads,
      // and park it next to the site while they work on foot ----
      let veh = this.vehicles.get(a.id);
      if (!veh) {
        veh = makeVehicle(a.vehicle || 'rescue');
        this.scene.add(veh.group);
        this.vehicles.set(a.id, veh);
      }
      const inVehicle = moving;
      entry.floaty.visible = !inVehicle;
      entry.label.position.y = inVehicle ? 7.4 : 5.55;
      let vX = a.pos.x, vZ = a.pos.z, vYaw = entry.yaw, vPulse = false;
      if (inVehicle) {
        const p = a.path[0];
        vYaw = p ? Math.atan2(p.x - a.pos.x, p.z - a.pos.z) : entry.yaw;
        vPulse = true;
        veh.wheels.forEach((w) => { w.rotation.x += dt * 16; });
      } else if (!a.taskId && a.state === 'idle' && !a.target) {
        // idle units park neatly at their home base (fire station, depot, medical store)
        const slot = (parseInt(String(a.id).split('-')[1], 10) || 1) - 1;
        const base = a.role === 'firefighter' ? facility('FIRESTATION') : a.role === 'medical' ? facility('MEDDEPOT') : facility('LOGISTICS');
        if (a.role === 'firefighter') { vX = base.x - 4.6 + slot * 4.6; vZ = base.z + 6.0; vYaw = Math.PI; }
        else if (a.role === 'medical') { vX = base.x - 6.2 + slot * 3.4; vZ = base.z - 5.6; vYaw = 0; }
        else { vX = base.x - 4.4 + slot * 4.4; vZ = base.z - 6.0; vYaw = 0; }
        vPulse = false;
      } else if (pushedToSite) {
        const dx = vx - pushedToSite.x, dz = vz - pushedToSite.z;
        const d = Math.hypot(dx, dz) || 1;
        vX = pushedToSite.x + (dx / d) * 7.7;
        vZ = pushedToSite.z + (dz / d) * 7.7;
        vYaw = entry.yaw;
        vPulse = a.state === 'working' || a.state === 'waiting_resupply';
      } else {
        vX = vx + Math.cos(entry.yaw) * 1.0 + 2.7;
        vZ = vz - Math.sin(entry.yaw) * 1.0 + 1.9;
        vYaw = entry.yaw + 0.3;
        vPulse = a.state === 'refilling' || a.state === 'restocking' || a.state === 'refill_wait';
      }
      veh.group.position.set(vX, BASE_Y, vZ);
      veh.group.rotation.y = vYaw;
      veh.group.visible = true;
      const lamp = Math.sin(t * 8 + entry.phase);
      if (dead) {
        veh.lightMat.color.setHex(0x6b7079);
        veh.lightMat.emissive.setHex(0x000000);
        veh.lightMat.emissiveIntensity = 0;
      } else {
        veh.lightMat.color.setHex(lamp > 0 ? 0xff5a4a : 0x4aa8ff);
        veh.lightMat.emissive.setHex(lamp > 0 ? 0xff3b2a : 0x2f7dff);
        veh.lightMat.emissiveIntensity = vPulse ? 0.7 + 1.5 * Math.abs(lamp) : 0.25;
      }
    }
    for (const [id, entry] of [...this.agentMeshes]) {
      if (!seen.has(id)) {
        this.scene.remove(entry.group);
        this.agentMeshes.delete(id);
        const veh = this.vehicles.get(id);
        if (veh) { this.scene.remove(veh.group); this.vehicles.delete(id); }
      }
    }

    // supply truck (driven by the coordinator, not an agent)
    const tr = sim.supplyTruck;
    if (tr && this.truck) {
      const tg = this.truck.group;
      tg.visible = true;
      const movingTruck = tr.state === 'to_requester' || tr.state === 'returning';
      let th = tr.heading || 0;
      if (tr.path && tr.path.length) th = Math.atan2(tr.path[0].x - tr.pos.x, tr.path[0].z - tr.pos.z);
      tg.position.set(tr.pos.x, BASE_Y, tr.pos.z);
      tg.rotation.y = th;
      if (movingTruck) this.truck.wheels.forEach((w) => { w.rotation.x += dt * 12; });
      const tl = Math.sin(t * 6);
      this.truck.lightMat.color.setHex(movingTruck && tl > 0 ? 0xff5a4a : 0xffc64a);
      this.truck.lightMat.emissive.setHex(movingTruck && tl > 0 ? 0xff3b2a : 0xffa71a);
      this.truck.lightMat.emissiveIntensity = movingTruck ? 0.6 + 1.4 * Math.abs(tl) : 0.2;
    }

    // incidents
    const seenInc = new Set();
    for (const inc of sim.incidents) {
      if (inc.status === 'completed') continue;
      seenInc.add(inc.id);
      const entry = this.ensureIncident(inc);
      const isFire = inc.type === 'fire';
      const pulse = 0.5 + 0.5 * Math.sin(t * (isFire ? 9 : 4) + inc.x);
      const p = entry.parts;

      entry.ring.scale.setScalar(1 + 0.08 * pulse);
      entry.ringMat.opacity = inc.status === 'bidding' || inc.status === 'pending' ? 0.55 + 0.35 * pulse : 0.4;
      entry.ring2Mat.opacity = 0.15 + 0.16 * pulse;
      entry.ring2.scale.setScalar(1 + 0.12 * Math.sin(t * 2.2 + inc.z));
      entry.beamMat.opacity = 0.04 + 0.05 * pulse;

      if (isFire) {
        const sev = inc.severity;
        p.flames.forEach((f, i) => {
          const k = 1 + sev * 0.08;
          f.scale.set(k * (0.9 + 0.15 * Math.sin(t * 12 + i * 2 + inc.x)), k * (0.95 + 0.2 * Math.sin(t * (10 + i * 2) + i + inc.z)), k * (0.9 + 0.15 * Math.cos(t * 11 + i)));
        });
        if (p.embers) {
          const pos = p.embers.geometry.attributes.position;
          for (let i = 0; i < p.emberN; i++) {
            const sx = p.emberSeeds[i * 3], sy = p.emberSeeds[i * 3 + 1], sz = p.emberSeeds[i * 3 + 2];
            const life = (t * (0.35 + sy * 0.3) + sy * 3) % 1;
            pos.setXYZ(i, sx * (1 + life * 1.4) + Math.sin(t * 3 + i) * 0.25, 1.5 + life * 5.6, sz * (1 + life * 1.4) + Math.cos(t * 2.4 + i) * 0.25);
          }
          pos.needsUpdate = true;
          p.embers.material.opacity = 0.75 + 0.2 * pulse;
        }
        if (p.smoke) {
          p.smoke.forEach((s, i) => {
            const ph = (t * 0.25 + i * 0.33) % 1;
            s.position.y = 4.2 + ph * 5.0;
            s.position.x = Math.sin(t * 0.8 + i * 2) * 0.7 + (i - 1) * 0.45;
            s.scale.setScalar(0.7 + ph * 1.2);
            s.material.opacity = 0.2 * (1 - ph) + 0.04;
            s.rotation.y = t * 0.4 + i;
          });
        }
        if (p.light) p.light.intensity = 16 + 8 * pulse;
      } else if (inc.type === 'rescue') {
        if (p.beacon) p.beacon.scale.setScalar(1 + 0.25 * pulse);
      } else if (p.cross) {
        const s = 1 + 0.06 * pulse;
        p.cross[0].scale.set(s, 1, 1);
        p.cross[1].scale.set(1, 1, s);
      }

      entry.marker.rotation.y = isFire ? Math.sin(t * 0.8 + inc.x) * 0.15 : t * 0.25;

      const frac = Math.max(0, Math.min(1, inc.workDone / inc.workRequired));
      const q = Math.round(frac * 40);
      if (q !== entry.progQ) {
        entry.progQ = q;
        entry.progArc.geometry.dispose();
        entry.progArc.geometry = new THREE.RingGeometry(3.12, 3.46, 48, 1, Math.PI / 2, Math.max(0.0001, frac * Math.PI * 2));
      }
      const selInc = this.selectedIncidentId === inc.id;
      entry.progMat.color.set(selInc ? 0xffe066 : inc.status === 'assigned' ? 0xffffff : 0x8ad8ff);
      if (selInc) entry.ring.scale.multiplyScalar(1.16);

      entry.label = swapBadge(entry.group, entry.label, inc.id, `severity ${inc.severity}`, {
        scale: 5.6, titleSize: 50, subSize: 26,
        border: `#${new THREE.Color(isFire ? 0xff7a1f : inc.type === 'rescue' ? 0x4cc9f0 : 0x3ddc97).getHexString()}cc`,
      });
    }
    for (const [id, entry] of [...this.incidentMeshes]) {
      if (!seenInc.has(id)) {
        this.scene.remove(entry.group);
        entry.group.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) {
            if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose());
            else { o.material.map?.dispose(); o.material.dispose(); }
          }
        });
        this.incidentMeshes.delete(id);
      }
    }

    // communication lines + bubbles
    this.syncCommunication(sim, t);

    // selected agent route
    const sel = this.selectedId ? sim.agentById(this.selectedId) : null;
    if (sel && !sel.failed && sel.path && sel.path.length) {
      const pts = [new THREE.Vector3(sel.pos.x, BASE_Y + 0.5, sel.pos.z), ...sel.path.map((p) => new THREE.Vector3(p.x, BASE_Y + 0.5, p.z))];
      this.routeLine.geometry.dispose();
      this.routeLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      this.routeLine.material.color.set(sel.color);
      this.routeLine.visible = true;
    } else {
      this.routeLine.visible = false;
    }
  }

  // ---- communication FX: temporary signal lines between agents + message bubbles ----
  syncCommunication(sim, t) {
    const msgs = sim.messages || [];
    if (!msgs.length) return;
    const fresh = msgs.filter((m) => m.id > this.lastMsgId && m.type !== 'status');
    if (fresh.length) {
      this.lastMsgId = fresh[fresh.length - 1].id;
      for (const m of fresh.slice(-6)) this.spawnCommFX(m, t);
    }
    this.commLines = this.commLines.filter((fx) => {
      const age = t - fx.born;
      if (age > fx.life) {
        this.scene.remove(fx.line); fx.line.geometry.dispose(); fx.line.material.dispose();
        return false;
      }
      fx.line.material.opacity = Math.max(0, 1 - age / fx.life) * 0.9;
      return true;
    });
    this.bubbles = this.bubbles.filter((fx) => {
      const age = t - fx.born;
      if (age > fx.life) {
        this.scene.remove(fx.sprite); fx.sprite.material.map?.dispose(); fx.sprite.material.dispose();
        return false;
      }
      const k = age / fx.life;
      fx.sprite.position.y = fx.baseY + k * 3.4;
      fx.sprite.material.opacity = k < 0.72 ? 1 : Math.max(0, (1 - k) / 0.28);
      return true;
    });
  }

  spawnCommFX(m, t) {
    const fromPos = this.agentDisplay.get(m.from);
    const toPos = this.agentDisplay.get(m.to);
    const colorHex = PRIORITY_COLOR[m.priority] || '#8fd3ff';
    const direct = fromPos && toPos && m.from !== m.to && !m.to.startsWith('role:') && m.to !== 'all';
    if (direct) {
      const a = new THREE.Vector3(fromPos.x, BASE_Y + 9.5, fromPos.z);
      const b = new THREE.Vector3(toPos.x, BASE_Y + 9.5, toPos.z);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mid.y += 3.5 + a.distanceTo(b) * 0.14;
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const geo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(22));
      const mat = new THREE.LineBasicMaterial({ color: new THREE.Color(colorHex), transparent: true, opacity: 0.9, depthWrite: false, depthTest: false });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = 32;
      this.scene.add(line);
      this.commLines.push({ line, born: t, life: 2.4 });
      if (this.commLines.length > 14) {
        const old = this.commLines.shift();
        this.scene.remove(old.line); old.line.geometry.dispose(); old.line.material.dispose();
      }
    }
    // bubble over the speaking agent; coordinator / environment / truck messages appear over
    // the receiving agent so the whole map shows who is being told what
    let anchor = fromPos;
    if (m.from === 'C-1' || m.from === 'ENV' || m.from === 'TRUCK-1') anchor = direct ? toPos : fromPos;
    if (!anchor) anchor = toPos;
    if (!anchor) return;
    while (this.bubbles.length >= 6) {
      const old = this.bubbles.shift();
      this.scene.remove(old.sprite); old.sprite.material.map?.dispose(); old.sprite.material.dispose();
    }
    const spr = makeBubble(bubbleShort(m), colorHex);
    const baseY = 13.6;
    spr.position.set(anchor.x, baseY, anchor.z);
    spr.material.opacity = 1;
    this.scene.add(spr);
    this.bubbles.push({ sprite: spr, born: t, life: 4.4, baseY });
  }

  render() {
    if (this.viewGoal) {
      const k = 0.075;
      this.camera.position.lerp(this.viewGoal.pos, k);
      this.controls.target.lerp(this.viewGoal.tgt, k);
      if (this.camera.position.distanceTo(this.viewGoal.pos) < 0.7 && this.controls.target.distanceTo(this.viewGoal.tgt) < 0.4) this.viewGoal = null;
    }
    if (!this.introDone) {
      if (this.introStart == null) this.introStart = performance.now();
      this.introT = Math.min(1, (performance.now() - this.introStart) / 1600);
      const e = easeOutCubic(this.introT);
      this.camera.position.lerpVectors(this.cameraStart, this.cameraHome, e);
      if (this.introT >= 1) this.introDone = true;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
