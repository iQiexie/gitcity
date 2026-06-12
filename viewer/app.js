/* GitCity — визуализатор истории git-репозитория. three.js r159 (глобальный THREE). */
(() => {
'use strict';

// ────────────────────────────── утилиты ──────────────────────────────
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
function strHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const fmtInt = (n) => n.toLocaleString('ru-RU');
const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtDate = (t) => (Number.isFinite(t) && t > 0 ? dateFmt.format(new Date(t * 1000)) : '—');

// ────────────────────────── палитра типов файлов ──────────────────────────
const EXT_HUES = {
  js: 42, mjs: 42, cjs: 44, ts: 205, tsx: 210, jsx: 26, vue: 150, svelte: 15,
  css: 330, scss: 335, sass: 335, less: 325, styl: 322,
  html: 18, htm: 18, ejs: 20, pug: 22,
  py: 168, rb: 358, php: 265, go: 190, rs: 21, java: 232, kt: 255, swift: 28,
  c: 213, h: 218, cpp: 224, cc: 224, hpp: 220, cs: 130, m: 200, mm: 202,
  sh: 115, bash: 115, zsh: 115, fish: 118, ps1: 120,
  md: 95, rst: 92, txt: 60, json: 75, yml: 82, yaml: 82, toml: 78, xml: 35, ini: 65,
  sql: 175, graphql: 320, proto: 185,
  svg: 285, png: 290, jpg: 292, jpeg: 292, gif: 288, ico: 286, webp: 290,
  lock: 55, sum: 55, mod: 188,
};
function extOf(path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}
function colorForFile(id, path, hueShift) {
  const ext = extOf(path);
  const known = EXT_HUES[ext] !== undefined;
  const hue = known ? EXT_HUES[ext] : strHash(ext || path) * 360;
  // редкие акцентные дома: ярче и насыщеннее — улицы не выглядят однородно
  const accent = hash01(id * 11 + 4) < 0.05;
  const sat = accent ? 0.78 : (known ? 0.55 : 0.42);
  const l = accent ? 0.5 : 0.56 + (hash01(id * 3 + 1) - 0.5) * 0.14;
  return new THREE.Color().setHSL((hue / 360 + (hueShift || 0) + 1) % 1, sat, l);
}
function colorForExt(ext) {
  const hue = EXT_HUES[ext] !== undefined ? EXT_HUES[ext] : strHash(ext) * 360;
  return new THREE.Color().setHSL(hue / 360, 0.52, 0.56);
}
const authorColor = (a) => new THREE.Color().setHSL(((a * 137.508) % 360) / 360, 0.62, 0.62);

// ────────────────────────────── константы города ──────────────────────────
const LOT = 4.2;           // участок под один дом
const STREET = 5;          // главные улицы между районами-островами
const ROOF_MAX = 4.4;      // ниже этой высоты у дома двускатная крыша
const H_CAP = 48;
const ROAD_CAP = 800;      // максимум дорожек на сцене
const PAIR_LIMIT = 18;     // максимум файлов коммита для подсчёта связей
const heightFor = (lines) => lines <= 0 ? 1.0 : Math.min(H_CAP, 1.0 + 3.3 * Math.log2(1 + lines / 22));
const EPS_M = new THREE.Matrix4().makeScale(0.0001, 0.0001, 0.0001);

// ─────────────────────────── раскладка города ───────────────────────────
// Каждый каталог верхнего уровня — отдельный район-«остров» со своей формой.
// Острова упаковываются вокруг центра в порядке появления в истории, поэтому
// очертания города уникальны для репозитория, а на старте финальный размер не виден.
function buildLayout(files, commits) {
  const root = { name: '', children: new Map(), files: [], weight: 0, depth: 0 };
  files.forEach((f, id) => {
    const parts = String(f.p).split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let ch = node.children.get(parts[i]);
      if (!ch) {
        ch = { name: parts[i], children: new Map(), files: [], weight: 0, depth: node.depth + 1 };
        node.children.set(parts[i], ch);
      }
      node = ch;
    }
    node.files.push(id);
  });
  (function calcW(n) {
    n.weight = n.files.length;
    for (const c of n.children.values()) n.weight += calcW(c);
    return n.weight;
  })(root);

  // номер коммита, в котором файл появился впервые → ранг района
  const NEVER = 0x7fffffff;
  const firstOf = new Int32Array(files.length).fill(NEVER);
  commits.forEach((c, ci) => {
    if (!Array.isArray(c.f)) return;
    for (const ch of c.f) {
      if (Array.isArray(ch) && Number.isInteger(ch[0]) && ch[0] >= 0 && ch[0] < files.length && firstOf[ch[0]] === NEVER) {
        firstOf[ch[0]] = ci;
      }
    }
  });

  const posX = new Float32Array(files.length);
  const posZ = new Float32Array(files.length);
  const distOfFile = new Int32Array(files.length);
  const gapFor = (depth) => depth <= 1 ? 3.0 : depth === 2 ? 2.0 : 1.3;

  function inset(r, g) {
    const w = Math.max(LOT * 0.9, r.w - 2 * g);
    const d = Math.max(LOT * 0.9, r.d - 2 * g);
    return { x: r.x + (r.w - w) / 2, z: r.z + (r.d - d) / 2, w, d };
  }

  // внутренняя раскладка одного острова (локальные координаты, остальное — как старый treemap)
  function layoutTop(isl, topIdx) {
    const top = isl.node;
    const depthOffset = top.depth - 1; // глубины внутри острова считаем относительно него
    const aspect = 0.72 + strHash(isl.name + '~a') * 0.7;
    const area = Math.max(1, top.weight) * LOT * LOT * 1.55;
    const w = Math.sqrt(area * aspect), d = area / w;
    const subs = [];
    let first = NEVER;

    function placeFiles(ids, rect) {
      const sorted = [...ids].sort((a, b) => files[a].p < files[b].p ? -1 : 1);
      const n = sorted.length;
      const cols = Math.max(1, Math.round(Math.sqrt(n * rect.w / Math.max(rect.d, 1))));
      const rows = Math.ceil(n / cols);
      const cw = rect.w / cols, cd = rect.d / rows;
      sorted.forEach((id, i) => {
        posX[id] = rect.x + ((i % cols) + 0.5) * cw;
        posZ[id] = rect.z + (Math.floor(i / cols) + 0.5) * cd;
        distOfFile[id] = topIdx;
        if (firstOf[id] < first) first = firstOf[id];
      });
    }

    function layoutNode(node, rect) {
      if (node.depth - depthOffset === 2 && !node.pseudo) subs.push({ x: rect.x, z: rect.z, w: rect.w, d: rect.d, name: node.name });
      const entries = [...node.children.values()];
      if (node.files.length) entries.push({ pseudo: true, files: node.files, weight: node.files.length, depth: node.depth + 1, children: new Map() });
      if (!entries.length) return;
      entries.sort((a, b) => b.weight - a.weight);
      split(entries, rect);
    }

    function split(list, rect) {
      if (list.length === 1) {
        const n = list[0];
        if (n.pseudo) placeFiles(n.files, inset(rect, 0.4));
        else layoutNode(n, inset(rect, gapFor(n.depth - depthOffset) / 2));
        return;
      }
      const total = list.reduce((s, n) => s + n.weight, 0) || 1;
      let acc = 0, cut = 1;
      for (let i = 0; i < list.length - 1; i++) {
        acc += list[i].weight;
        cut = i + 1;
        if (acc >= total / 2) break;
      }
      const a = list.slice(0, cut), b = list.slice(cut);
      const wa = a.reduce((s, n) => s + n.weight, 0);
      const ratio = clamp(wa / total, 0.08, 0.92);
      let ra, rb;
      if (rect.w >= rect.d) {
        ra = { x: rect.x, z: rect.z, w: rect.w * ratio, d: rect.d };
        rb = { x: rect.x + rect.w * ratio, z: rect.z, w: rect.w * (1 - ratio), d: rect.d };
      } else {
        ra = { x: rect.x, z: rect.z, w: rect.w, d: rect.d * ratio };
        rb = { x: rect.x, z: rect.z + rect.d * ratio, w: rect.w, d: rect.d * (1 - ratio) };
      }
      split(a, ra);
      split(b, rb);
    }

    const entries = [...top.children.values()];
    if (top.files.length) entries.push({ pseudo: true, files: top.files, weight: top.files.length, depth: top.depth + 1, children: new Map() });
    if (entries.length) {
      entries.sort((a, b) => b.weight - a.weight);
      split(entries, inset({ x: 0, z: 0, w, d }, 0.7));
    }
    return {
      name: isl.name, pseudo: isl.pseudo, weight: top.weight, subs, first,
      hueShift: (strHash(isl.name + '~h') - 0.5) * 0.16,
      rect: { x: 0, z: 0, w, d },
    };
  }

  // остров = каталог разумного размера; гигантский каталог (привет, app/ на 90% репозитория)
  // распадается на под-районы, чтобы город не сливался в один сплошной квадрат
  const MAX_ISL = Math.max(24, root.weight * 0.12);
  const islands = [];
  (function collect(node, path, depth) {
    const splitMore = depth < 3 && node.weight > MAX_ISL && node.children.size > 0;
    if (node !== root && !splitMore) {
      islands.push({ node, name: path, pseudo: false });
      return;
    }
    for (const [nm, ch] of node.children) collect(ch, path ? path + '/' + nm : nm, depth + 1);
    if (node.files.length) {
      islands.push({
        node: { children: new Map(), files: node.files, weight: node.files.length, depth: node.depth + 1 },
        name: node === root ? '·' : path,
        pseudo: node === root,
      });
    }
  })(root, '', 0);
  const laid = islands.map((isl, i) => layoutTop(isl, i));

  // упаковка островов: первый по истории — в центре, остальные прирастают по периметру
  const order = laid.map((t, i) => i).sort((a, b) => (laid[a].first - laid[b].first) || (laid[b].weight - laid[a].weight));
  const sep = (a, b, g) =>
    a.x + a.w + g <= b.x || b.x + b.w + g <= a.x || a.z + a.d + g <= b.z || b.z + b.d + g <= a.z;
  const placed = [];
  let bb = null;
  for (const oi of order) {
    const t = laid[oi];
    const { w, d } = t.rect;
    let best = null;
    if (!placed.length) {
      best = { x: -w / 2, z: -d / 2 };
    } else {
      const cx = (bb.x0 + bb.x1) / 2, cz = (bb.z0 + bb.z1) / 2;
      let bestScore = Infinity, k = 0;
      for (const p of placed) {
        const cand = [
          { x: p.x + p.w + STREET, z: p.z }, { x: p.x + p.w + STREET, z: p.z + p.d - d }, { x: p.x + p.w + STREET, z: p.z + (p.d - d) / 2 },
          { x: p.x - STREET - w, z: p.z }, { x: p.x - STREET - w, z: p.z + p.d - d }, { x: p.x - STREET - w, z: p.z + (p.d - d) / 2 },
          { x: p.x, z: p.z + p.d + STREET }, { x: p.x + p.w - w, z: p.z + p.d + STREET }, { x: p.x + (p.w - w) / 2, z: p.z + p.d + STREET },
          { x: p.x, z: p.z - STREET - d }, { x: p.x + p.w - w, z: p.z - STREET - d }, { x: p.x + (p.w - w) / 2, z: p.z - STREET - d },
        ];
        for (const c of cand) {
          const r = { x: c.x, z: c.z, w, d };
          let ok = true;
          for (const q of placed) if (!sep(r, q, STREET * 0.98)) { ok = false; break; }
          if (!ok) continue;
          // компактный «клубок»: минимизируем разрастание габарита + лёгкий детерминированный шум
          const score = Math.max(Math.max(bb.x1, r.x + w) - Math.min(bb.x0, r.x), Math.max(bb.z1, r.z + d) - Math.min(bb.z0, r.z))
            + 0.35 * Math.hypot(r.x + w / 2 - cx, r.z + d / 2 - cz)
            + strHash(t.name + (k++)) * 2.5;
          if (score < bestScore) { bestScore = score; best = c; }
        }
      }
      if (!best) best = { x: bb.x1 + STREET, z: bb.z0 };
    }
    t.rect.x = best.x;
    t.rect.z = best.z;
    placed.push({ x: best.x, z: best.z, w, d });
    bb = bb
      ? { x0: Math.min(bb.x0, best.x), x1: Math.max(bb.x1, best.x + w), z0: Math.min(bb.z0, best.z), z1: Math.max(bb.z1, best.z + d) }
      : { x0: best.x, x1: best.x + w, z0: best.z, z1: best.z + d };
  }

  // центрируем и переводим дома в мировые координаты
  const ox = (bb.x0 + bb.x1) / 2, oz = (bb.z0 + bb.z1) / 2;
  for (const t of laid) { t.rect.x -= ox; t.rect.z -= oz; }
  files.forEach((f, id) => {
    const t = laid[distOfFile[id]];
    posX[id] += t.rect.x;
    posZ[id] += t.rect.z;
  });

  const side = Math.max(30, bb.x1 - bb.x0, bb.z1 - bb.z0);
  return {
    posX, posZ, tops: laid, side, distOfFile,
    bbox: { x0: bb.x0 - ox, x1: bb.x1 - ox, z0: bb.z0 - oz, z1: bb.z1 - oz },
  };
}

// ─────────────────────────── уличный граф ───────────────────────────
// Сетка улиц в зазорах между островами (линии Ханана от границ районов + кольцевая).
// По ней ездят машины и ходят авторы; узлы с обеими осями — перекрёстки со светофорами.
class StreetGraph {
  constructor(rects, bbox) {
    const M = STREET / 2;
    const xsRaw = [bbox.x0 - 7, bbox.x1 + 7], zsRaw = [bbox.z0 - 7, bbox.z1 + 7];
    for (const r of rects) {
      xsRaw.push(r.x - M, r.x + r.w + M);
      zsRaw.push(r.z - M, r.z + r.d + M);
    }
    const dedupe = (arr) => {
      arr.sort((a, b) => a - b);
      const out = [];
      for (const v of arr) if (!out.length || v - out[out.length - 1] > 0.9) out.push(v);
      return out;
    };
    const xs = dedupe(xsRaw), zs = dedupe(zsRaw);
    const W = xs.length, H = zs.length;
    const inside = (x, z) => rects.some((r) => x > r.x + 0.4 && x < r.x + r.w - 0.4 && z > r.z + 0.4 && z < r.z + r.d - 0.4);
    // улицы только у кварталов: дальняя решётка в чистом поле не нужна ни глазам, ни машинам
    const nearRect = (x, z) => rects.some((r) => {
      const dx = Math.max(r.x - x, 0, x - r.x - r.w);
      const dz = Math.max(r.z - z, 0, z - r.z - r.d);
      return Math.max(dx, dz) <= 13;
    });

    this.nodes = [];
    const idOf = new Int32Array(W * H).fill(-1);
    for (let i = 0; i < W; i++) for (let j = 0; j < H; j++) {
      if (inside(xs[i], zs[j]) || !nearRect(xs[i], zs[j])) continue;
      idOf[i * H + j] = this.nodes.length;
      this.nodes.push({ x: xs[i], z: zs[j], adj: [], cross: false });
    }
    this.edges = [];
    const blockedX = (x0, x1, z) => rects.some((r) =>
      z > r.z + 0.4 && z < r.z + r.d - 0.4 && x1 > r.x + 0.4 && x0 < r.x + r.w - 0.4);
    const blockedZ = (z0, z1, x) => rects.some((r) =>
      x > r.x + 0.4 && x < r.x + r.w - 0.4 && z1 > r.z + 0.4 && z0 < r.z + r.d - 0.4);
    const addEdge = (a, b, axis) => {
      const e = { a, b, axis, len: Math.abs(this.nodes[a].x - this.nodes[b].x) + Math.abs(this.nodes[a].z - this.nodes[b].z) };
      const ei = this.edges.length;
      this.edges.push(e);
      this.nodes[a].adj.push({ to: b, ei, axis });
      this.nodes[b].adj.push({ to: a, ei, axis });
    };
    for (let i = 0; i < W; i++) for (let j = 0; j < H; j++) {
      const a = idOf[i * H + j];
      if (a < 0) continue;
      if (i + 1 < W) {
        const b = idOf[(i + 1) * H + j];
        if (b >= 0 && !blockedX(xs[i], xs[i + 1], zs[j])) addEdge(a, b, 'x');
      }
      if (j + 1 < H) {
        const b = idOf[i * H + j + 1];
        if (b >= 0 && !blockedZ(zs[j], zs[j + 1], xs[i])) addEdge(a, b, 'z');
      }
    }
    // светофоры — только на «настоящих» 4-сторонних перекрёстках, с прореживанием:
    // лес зелёных огоньков на каждом углу выглядит как гирлянда, а не как город
    this.crossings = [];
    this.nodes.forEach((n, i) => {
      const ax = n.adj.filter((e) => e.axis === 'x').length;
      const az = n.adj.filter((e) => e.axis === 'z').length;
      if (ax >= 2 && az >= 2) this.crossings.push(i);
    });
    const picked = [];
    for (const ci of this.crossings) {
      const n = this.nodes[ci];
      if (picked.every((pi) => Math.abs(this.nodes[pi].x - n.x) + Math.abs(this.nodes[pi].z - n.z) > 13)) {
        picked.push(ci);
        if (picked.length >= 240) break;
      }
    }
    this.crossings = picked;
    for (const ci of picked) this.nodes[ci].cross = true; // машины и пешеходы реагируют только на «живые» светофоры
  }

  nearest(x, z) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const d = Math.abs(n.x - x) + Math.abs(n.z - z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  // A* по манхэттену
  path(a, b) {
    if (a < 0 || b < 0) return null;
    if (a === b) return [a];
    const N = this.nodes.length;
    const g = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const done = new Uint8Array(N);
    const h = (i) => Math.abs(this.nodes[i].x - this.nodes[b].x) + Math.abs(this.nodes[i].z - this.nodes[b].z);
    g[a] = 0;
    const open = [[h(a), a]];
    while (open.length) {
      let mi = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[mi][0]) mi = i;
      const u = open.splice(mi, 1)[0][1];
      if (u === b) break;
      if (done[u]) continue;
      done[u] = 1;
      for (const e of this.nodes[u].adj) {
        const ng = g[u] + this.edges[e.ei].len;
        if (ng < g[e.to]) {
          g[e.to] = ng;
          prev[e.to] = u;
          open.push([ng + h(e.to), e.to]);
        }
      }
    }
    if (prev[b] < 0) return null;
    const out = [b];
    let cur = b;
    while (cur !== a) { cur = prev[cur]; if (cur < 0) return null; out.push(cur); }
    return out.reverse();
  }

  // маршрут точка→точка: заезд на сетку, путь по узлам, съезд; flags[i]=1 — точка-перекрёсток
  route(x0, z0, x1, z1) {
    const a = this.nearest(x0, z0), b = this.nearest(x1, z1);
    const ids = this.path(a, b);
    const pts = [new THREE.Vector3(x0, 0, z0)];
    const flags = [0];
    if (ids) for (const i of ids) {
      const n = this.nodes[i];
      const p = new THREE.Vector3(n.x, 0, n.z);
      if (p.distanceTo(pts[pts.length - 1]) > 0.6) { pts.push(p); flags.push(n.cross ? 1 : 0); }
    }
    const end = new THREE.Vector3(x1, 0, z1);
    if (end.distanceTo(pts[pts.length - 1]) > 0.6) { pts.push(end); flags.push(0); }
    if (pts.length < 2) { pts.push(end.clone().add(new THREE.Vector3(0.7, 0, 0))); flags.push(0); }
    return { pts, flags };
  }
}

// ─────────────────────────── машины ───────────────────────────
// Курьеры-коммиты, машины-комьютеры авторов и фоновый трафик по co-change связям.
const CAR_CAP = 220;
class CarSystem {
  constructor(scene) {
    const bodyGeo = new THREE.BoxGeometry(1.7, 0.55, 0.95);
    bodyGeo.translate(0, 0.45, 0);
    this.bodyMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.bodies = new THREE.InstancedMesh(bodyGeo, this.bodyMat, CAR_CAP);
    const cabGeo = new THREE.BoxGeometry(0.85, 0.42, 0.8);
    cabGeo.translate(-0.08, 0.95, 0);
    this.cabMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.cabs = new THREE.InstancedMesh(cabGeo, this.cabMat, CAR_CAP);
    for (const m of [this.bodies, this.cabs]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      scene.add(m);
    }
    this.cars = [];
    this._dummy = new THREE.Object3D();
    this._col = new THREE.Color();
    this.lightPhase = 'x'; // у какой оси сейчас зелёный
  }

  spawn(route, color, opts = {}) {
    if (this.cars.length >= CAR_CAP || !route || route.pts.length < 2) {
      if (opts.onArrive) opts.onArrive();
      return null;
    }
    const car = {
      pts: route.pts, nodeFlags: route.flags,
      seg: 0, s: 0,
      speed: 11 + hash01(this.cars.length * 17 + 5) * 5,
      color: color || new THREE.Color(0xcccccc),
      loop: !!opts.loop,
      onArrive: opts.onArrive || null,
      tag: opts.tag || '',
      wait: opts.delay || 0,
      done: false,
    };
    this.cars.push(car);
    return car;
  }

  removeByTag(tag) {
    this.cars = this.cars.filter((c) => c.tag !== tag);
  }

  countByTag(prefix) {
    let n = 0;
    for (const c of this.cars) if (c.tag.startsWith(prefix)) n++;
    return n;
  }

  clear() {
    for (const c of this.cars) c.onArrive = null;
    this.cars = [];
    this.bodies.count = 0;
    this.cabs.count = 0;
  }

  update(dt) {
    const alive = [];
    for (const car of this.cars) {
      if (car.wait > 0) {
        car.wait -= dt;
        alive.push(car);
        continue;
      }
      let remaining = car.speed * dt;
      let guard = 8;
      while (remaining > 0 && guard-- > 0) {
        const a = car.pts[car.seg], b = car.pts[car.seg + 1];
        if (!b) { car.done = true; break; }
        const segLen = Math.max(a.distanceTo(b), 0.001);
        const axis = Math.abs(b.x - a.x) > Math.abs(b.z - a.z) ? 'x' : 'z';
        // красный: тормозим за 1.6 до перекрёстка (на коротких сегментах — у начала, не проскакиваем)
        const stopAt = Math.max(segLen - 1.6, 0);
        if (car.nodeFlags && car.nodeFlags[car.seg + 1] && axis !== this.lightPhase
            && car.s + remaining > stopAt && car.s < stopAt + 0.05) {
          car.s = stopAt;
          remaining = 0;
          break;
        }
        car.s += remaining;
        remaining = 0;
        if (car.s >= segLen) {
          remaining = car.s - segLen;
          car.s = 0;
          car.seg++;
          if (car.seg >= car.pts.length - 1) {
            if (car.loop) {
              car.pts = [...car.pts].reverse();
              car.nodeFlags = [...car.nodeFlags].reverse();
              car.seg = 0;
              car.wait = 0.6 + hash01(car.speed * 99) * 1.4;
            } else {
              if (car.onArrive) car.onArrive();
              car.done = true;
            }
            break;
          }
        }
      }
      if (!car.done) alive.push(car);
    }
    this.cars = alive;

    const d = this._dummy;
    let m = 0;
    for (const car of this.cars) {
      const a = car.pts[car.seg], b = car.pts[car.seg + 1] || a;
      const segLen = Math.max(a.distanceTo(b), 0.001);
      const t = clamp(car.s / segLen, 0, 1);
      d.position.set(lerp(a.x, b.x, t), 0.12, lerp(a.z, b.z, t));
      d.rotation.set(0, Math.atan2(-(b.z - a.z), b.x - a.x), 0);
      d.scale.setScalar(1);
      d.updateMatrix();
      this.bodies.setMatrixAt(m, d.matrix);
      this.cabs.setMatrixAt(m, d.matrix);
      this.bodies.setColorAt(m, car.color);
      this.cabs.setColorAt(m, this._col.copy(car.color).multiplyScalar(0.6));
      m++;
    }
    this.bodies.count = m;
    this.cabs.count = m;
    this.bodies.instanceMatrix.needsUpdate = true;
    this.cabs.instanceMatrix.needsUpdate = true;
    if (this.bodies.instanceColor) {
      this.bodies.instanceColor.needsUpdate = true;
      this.cabs.instanceColor.needsUpdate = true;
    }
  }

  setVisible(v) {
    this.bodies.visible = v;
    this.cabs.visible = v;
  }

  dispose() {
    this.bodies.dispose();
    this.cabs.dispose();
  }
}

// ─────────────────────── изометрическая камера/управление ───────────────────────
class IsoControls {
  static KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);

  constructor(camera, dom, onDblClick) {
    this.cam = camera;
    this.dom = dom;
    this.target = new THREE.Vector3();
    this.azimuth = Math.PI * 0.78;
    this.polar = 0.95;             // угол от вертикали
    this.zoom = 80;                // половина видимой высоты, мировые единицы
    this.minZoom = 6;
    this.maxZoom = 900;
    this.dist = 1200;
    this._ptrs = new Map();
    this._mode = null;
    this.userTouched = false; // пока false — камера сама следит за ростом города
    this._plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this._ray = new THREE.Raycaster();
    this._tmp = new THREE.Vector3();

    this._h = [
      ['pointerdown', (e) => this._down(e)],
      ['pointermove', (e) => this._move(e)],
      ['pointerup', (e) => this._up(e)],
      ['pointercancel', (e) => this._up(e)],
      ['wheel', (e) => this._wheel(e), { passive: false }],
      ['contextmenu', (e) => e.preventDefault()],
      ['dblclick', () => onDblClick && onDblClick()],
    ];
    for (const [t, fn, o] of this._h) dom.addEventListener(t, fn, o);

    // WASD — полёт камеры над городом
    this._keys = new Set();
    this._hw = [
      ['keydown', (e) => {
        if (e.target && e.target.tagName === 'INPUT') return;
        if (IsoControls.KEYS.has(e.code)) { this._keys.add(e.code); this.userTouched = true; }
      }],
      ['keyup', (e) => this._keys.delete(e.code)],
      ['blur', () => this._keys.clear()],
    ];
    for (const [t, fn] of this._hw) window.addEventListener(t, fn);
  }

  dispose() {
    for (const [t, fn, o] of this._h) this.dom.removeEventListener(t, fn, o);
    for (const [t, fn] of this._hw) window.removeEventListener(t, fn);
  }

  updateKeys(dt) {
    if (!this._keys.size) return;
    const sp = this.zoom * 1.5 * dt; // скорость пропорциональна масштабу
    const fwd = new THREE.Vector3(-Math.cos(this.azimuth), 0, -Math.sin(this.azimuth));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    if (this._keys.has('KeyW')) this.target.addScaledVector(fwd, sp);
    if (this._keys.has('KeyS')) this.target.addScaledVector(fwd, -sp);
    if (this._keys.has('KeyD')) this.target.addScaledVector(right, sp);
    if (this._keys.has('KeyA')) this.target.addScaledVector(right, -sp);
    this.apply();
  }

  groundAt(clientX, clientY) {
    const r = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this._ray.setFromCamera(ndc, this.cam);
    const p = new THREE.Vector3();
    return this._ray.ray.intersectPlane(this._plane, p) ? p : null;
  }

  _down(e) {
    this.userTouched = true;
    this.dom.setPointerCapture(e.pointerId);
    this._ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this._ptrs.size === 1) {
      this._mode = (e.button === 2 || e.button === 1 || e.shiftKey) ? 'pan' : 'rotate';
    } else this._mode = 'touch';
  }

  _move(e) {
    const p = this._ptrs.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;

    if (this._ptrs.size === 2) {
      const pts = [...this._ptrs.values()];
      const before = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      p.x = e.clientX; p.y = e.clientY;
      const pts2 = [...this._ptrs.values()];
      const after = Math.hypot(pts2[0].x - pts2[1].x, pts2[0].y - pts2[1].y);
      if (before > 0 && after > 0) this.zoom = clamp(this.zoom * before / after, this.minZoom, this.maxZoom);
      this._panPx(dx / 2, dy / 2);
      this.apply();
      return;
    }
    p.x = e.clientX; p.y = e.clientY;
    if (this._mode === 'rotate') {
      this.azimuth -= dx * 0.0055;
      this.polar = clamp(this.polar - dy * 0.004, 0.22, 1.35);
      this.apply();
    } else if (this._mode === 'pan') {
      this._panPx(dx, dy);
      this.apply();
    }
  }

  _panPx(dx, dy) {
    const wpp = (this.zoom * 2) / this.dom.clientHeight;
    const fwd = new THREE.Vector3(-Math.cos(this.azimuth), 0, -Math.sin(this.azimuth));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    this.target.addScaledVector(right, -dx * wpp);
    // проекция наземного fwd на экранную вертикаль = cos(polar); пол 0.35 ограничивает скорость на пологих углах
    this.target.addScaledVector(fwd, dy * wpp / Math.max(0.35, Math.cos(this.polar)));
  }

  _up(e) {
    this._ptrs.delete(e.pointerId);
    if (!this._ptrs.size) this._mode = null;
  }

  _wheel(e) {
    e.preventDefault();
    this.userTouched = true;
    const before = this.groundAt(e.clientX, e.clientY);
    this.zoom = clamp(this.zoom * Math.exp(e.deltaY * 0.0011), this.minZoom, this.maxZoom);
    this.apply();
    const after = this.groundAt(e.clientX, e.clientY);
    if (before && after) {
      this.target.add(before.sub(after));
      this.apply();
    }
  }

  apply() {
    const aspect = this.dom.clientWidth / Math.max(1, this.dom.clientHeight);
    const z = this.zoom;
    this.cam.left = -z * aspect; this.cam.right = z * aspect;
    this.cam.top = z; this.cam.bottom = -z;
    this.cam.near = 1; this.cam.far = this.dist * 4;
    const sp = Math.sin(this.polar), cp = Math.cos(this.polar);
    this.cam.position.set(
      this.target.x + this.dist * sp * Math.cos(this.azimuth),
      this.target.y + this.dist * cp,
      this.target.z + this.dist * sp * Math.sin(this.azimuth)
    );
    this.cam.lookAt(this.target);
    this.cam.updateProjectionMatrix();
  }
}

// ────────────────────────────── житель (автор) ──────────────────────────────
const SKIN = 0xffd9b3, HAT = 0xffb454;
let labelsVisible = true;

function makeNameSprite(text, color) {
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d');
  const font = '600 42px "IBM Plex Mono", monospace';
  ctx.font = font;
  const tw = Math.min(420, ctx.measureText(text).width);
  cv.width = Math.ceil(tw + 44);
  cv.height = 76;
  const c2 = cv.getContext('2d');
  c2.font = font;
  c2.fillStyle = 'rgba(12,14,22,.72)';
  if (c2.roundRect) {
    c2.beginPath();
    c2.roundRect(0, 4, cv.width, 64, 16);
    c2.fill();
  } else {
    c2.fillRect(0, 4, cv.width, 64); // браузеры без roundRect (до 2022) — просто прямые углы
  }
  c2.fillStyle = color;
  c2.textAlign = 'center';
  c2.textBaseline = 'middle';
  c2.fillText(text, cv.width / 2, 38, 420);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  const h = 1.05;
  sp.scale.set(h * cv.width / cv.height, h, 1);
  return sp;
}

class Person {
  constructor(scene, authorIdx, name, withLabel) {
    this.color = authorColor(authorIdx);
    this.group = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color: this.color });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 0.72, 4, 10), mat);
    body.position.y = 0.92;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 10), new THREE.MeshLambertMaterial({ color: SKIN }));
    head.position.y = 1.66;
    const hatMat = new THREE.MeshLambertMaterial({ color: HAT });
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.07, 14), hatMat);
    brim.position.y = 1.82;
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.33, 0.22, 14), hatMat);
    top.position.y = 1.94;
    body.castShadow = head.castShadow = true;
    this.group.add(body, head, brim, top);
    this.label = null;
    if (withLabel) {
      this.label = makeNameSprite(String(name).slice(0, 24), '#ffe2b8');
      this.label.position.y = 2.85;
      this.label.visible = labelsVisible;
      this.group.add(this.label);
    }

    this.from = new THREE.Vector3();
    this.to = new THREE.Vector3();
    this.path = null;
    this.t = 1;
    this.dur = 0.4;
    this.pulse = 9;
    this.spawn = 0;
    this.group.scale.setScalar(0.01);
    scene.add(this.group);
  }
  setPos(p) {
    this.from.copy(p); this.to.copy(p); this.t = 1;
    this.path = null;
    this.group.position.set(p.x, 0, p.z);
  }
  walkTo(p, dur) {
    this.path = null;
    this.from.copy(this.group.position); this.from.y = 0;
    this.to.copy(p);
    this.t = 0;
    this.dur = dur;
  }
  // пешеходный маршрут по тротуарам; на перекрёстке ждёт «своего» зелёного
  walkPath(route, speed) {
    this.t = 1;
    this.path = { pts: route.pts, flags: route.flags, seg: 0, s: 0, speed: speed || 6.5 };
  }
  doPulse() { this.pulse = 0; }
  update(dt, lightPhase) {
    if (this.spawn < 1) {
      this.spawn = Math.min(1, this.spawn + dt * 3);
    }
    let s = (0.7 + 0.55 * easeInOut(this.spawn)) * 1.06;
    if (this.pulse < 1) {
      this.pulse += dt * 2.2;
      s *= 1 + 0.33 * Math.exp(-this.pulse * 5);
    }
    this.group.scale.setScalar(Math.max(0.01, s));
    if (this.path) {
      const p = this.path;
      let remaining = p.speed * dt;
      let walked = false;
      let guard = 6;
      while (remaining > 0 && guard-- > 0) {
        const a = p.pts[p.seg], b = p.pts[p.seg + 1];
        if (!b) { this.path = null; break; }
        const segLen = Math.max(a.distanceTo(b), 0.001);
        const axis = Math.abs(b.x - a.x) > Math.abs(b.z - a.z) ? 'x' : 'z';
        // переходим перпендикулярную улицу: безопасно, когда зелёный у НАШЕЙ оси
        if (p.flags && p.flags[p.seg] && p.s < 0.05 && lightPhase && axis !== lightPhase) {
          remaining = 0;
          break;
        }
        walked = true;
        p.s += remaining;
        remaining = 0;
        if (p.s >= segLen) {
          remaining = p.s - segLen;
          p.s = 0;
          p.seg++;
          if (p.seg >= p.pts.length - 1) {
            const end = p.pts[p.pts.length - 1];
            this.group.position.set(end.x, 0, end.z);
            this.path = null;
            break;
          }
        }
      }
      if (this.path) {
        const a = p.pts[p.seg], b = p.pts[p.seg + 1] || a;
        const segLen = Math.max(a.distanceTo(b), 0.001);
        const t = clamp(p.s / segLen, 0, 1);
        this.group.position.set(lerp(a.x, b.x, t), 0, lerp(a.z, b.z, t));
        this._bob = walked ? (this._bob || 0) + dt : 0;
        this.group.position.y = walked ? Math.abs(Math.sin(this._bob * 9)) * 0.22 : 0;
      }
      return;
    }
    if (this.t < 1) {
      this.t = Math.min(1, this.t + dt / this.dur);
      const e = easeInOut(this.t);
      this.group.position.lerpVectors(this.from, this.to, e);
      this.group.position.y = Math.abs(Math.sin(this.t * Math.PI * 5)) * 0.32 * Math.sin(Math.min(1, this.t) * Math.PI);
    } else this.group.position.y = 0;
  }
  dispose(scene) {
    scene.remove(this.group);
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
    });
  }
}

// ────────────────────────────── город ──────────────────────────────
class City {
  static C_DAY = new THREE.Color(0xffd2a0);
  static C_NIGHT = new THREE.Color(0x7e8fd6);

  constructor(stage, data, layout) {
    this.data = data;
    this.layout = layout;
    const n = data.files.length;

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
    this.controls = new IsoControls(this.camera, renderer.domElement, () => this.fit());
    this.controls.dist = Math.max(600, layout.side * 2.2);

    // свет: закатное солнце + небо (солнце со стороны стартовой камеры, чтобы видеть освещённые фасады)
    const hemi = new THREE.HemisphereLight(0x9fabe8, 0x8a7560, 1.15);
    const sun = new THREE.DirectionalLight(0xffd2a0, 1.6);
    this.sun = sun;
    const s = layout.side;
    // высота солнца с учётом H_CAP: в маленьком городе небоскрёбы не должны вылезать из shadow-фрустума
    sun.position.set(-s * 0.5, Math.max(s * 0.7, H_CAP * 1.6), s * 0.35);
    this.shadows = n <= 6000;
    if (this.shadows) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      const c = sun.shadow.camera;
      c.left = -s * 0.85; c.right = s * 0.85; c.top = s * 0.85; c.bottom = -s * 0.85;
      c.near = 1; c.far = s * 2.6 + H_CAP * 2;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.5;
    }
    this.hemi = hemi;
    this.scene.add(hemi, sun);

    // земля и кварталы
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(s * 4.5, s * 4.5),
      new THREE.MeshLambertMaterial({ color: 0x8a7a66 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = this.shadows;
    this.scene.add(ground);
    this._buildDistricts();

    // дома: до 3 инстансированных секций-кубов на дом (силуэты по «классу» здания)
    // + крыши-пирамидки для малышей + антенны для небоскрёбов
    this.simple = n > 25000; // на гигантских репозиториях — по одному кубу на дом
    this.slots = this.simple ? 1 : 3;
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    boxGeo.translate(0, 0.5, 0);
    this.buildings = new THREE.InstancedMesh(boxGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), n * this.slots);
    this.buildings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.buildings.castShadow = this.buildings.receiveShadow = this.shadows;
    this.buildings.frustumCulled = false;

    const roofGeo = new THREE.ConeGeometry(0.74, 1, 4);
    roofGeo.rotateY(Math.PI / 4);
    roofGeo.translate(0, 0.5, 0);
    this.roofs = new THREE.InstancedMesh(roofGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), n);
    this.roofs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.roofs.castShadow = this.shadows;
    this.roofs.frustumCulled = false;

    const antGeo = new THREE.CylinderGeometry(0.06, 0.06, 1, 5);
    antGeo.translate(0, 0.5, 0);
    this.antennas = new THREE.InstancedMesh(antGeo, new THREE.MeshLambertMaterial({ color: 0x2e3138 }), this.simple ? 1 : n);
    this.antennas.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.antennas.frustumCulled = false;

    for (let i = 0; i < n * this.slots; i++) this.buildings.setMatrixAt(i, EPS_M);
    for (let i = 0; i < n; i++) this.roofs.setMatrixAt(i, EPS_M);
    for (let i = 0; i < this.antennas.count; i++) this.antennas.setMatrixAt(i, EPS_M);
    // ручная щедрая сфера: иначе первый raycast закеширует вырожденную (все инстансы в eps у нуля)
    // и тултипы умрут — setMatrixAt boundingSphere не инвалидирует
    this.buildings.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, H_CAP / 2, 0), s * 0.75 + H_CAP);
    this.scene.add(this.buildings, this.roofs, this.antennas);

    // связи файлов (co-change): по ним пускаем фоновый трафик
    this.pairs = new Map();        // key -> {a, b, n}
    this.activePairs = [];
    this.routesDirty = false;
    this._routeTimer = 0;
    this._routeCache = new Map();

    // уличная инфраструктура: граф, асфальт, зебры, светофоры, посёлок авторов, машины
    this._buildInfra();
    this.cars = new CarSystem(this.scene);
    this._commuteGen = new Map();
    this._lightClock = 0;
    this._phase = 'x';

    // офис компании — самое высокое здание города
    this.officeId = -1;
    this._officeDirty = false;
    this._buildBillboard();

    // день/ночь по времени коммитов
    this.nightF = 0;

    // состояние домов
    this.targetH = new Float32Array(n);
    this.dispH = new Float32Array(n);
    this.wArr = new Float32Array(n);
    this.dArr = new Float32Array(n);
    this.spawned = new Uint8Array(n);
    this.dying = new Uint8Array(n);
    this.animSet = new Set();
    this._dummy = new THREE.Object3D();
    this._col = new THREE.Color();
    this.bounds = null; // габариты «построенной» части города — за ними следит камера

    this.persons = new Map();

    // пыль при стройке
    this._initPuffs();

    this.fit();
  }

  _buildDistricts() {
    // каждый район-остров — своя группа: появляется вместе с первым домом
    this.distGroups = [];
    this._plateMat = new THREE.MeshLambertMaterial({
      vertexColors: true, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
    });
    const c = new THREE.Color();
    for (const top of this.layout.tops) {
      const g = new THREE.Group();
      g.position.set(top.rect.x, 0, top.rect.z);
      const pos = [], col = [], idx = [];
      const quad = (x, z, w, d, y) => {
        const base = pos.length / 3;
        pos.push(x, y, z, x + w, y, z, x, y, z + d, x + w, y, z + d);
        for (let k = 0; k < 4; k++) col.push(c.r, c.g, c.b);
        idx.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
      };
      c.setHSL(strHash(top.name), 0.18, 0.6);
      quad(0, 0, top.rect.w, top.rect.d, 0.035);
      for (const s of top.subs) {
        c.setHSL(strHash(s.name), 0.18, 0.65);
        quad(s.x, s.z, s.w, s.d, 0.065);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, this._plateMat);
      mesh.receiveShadow = this.shadows;
      g.add(mesh);

      if (!top.pseudo && top.rect.w >= 15 && top.weight >= 3) {
        const cv = document.createElement('canvas');
        const ctx = cv.getContext('2d');
        const text = top.name.slice(0, 40).toUpperCase();
        const font = '700 52px "IBM Plex Mono", monospace';
        ctx.font = font;
        cv.width = Math.min(1400, Math.ceil(ctx.measureText(text).width + 20));
        cv.height = 72;
        const c2 = cv.getContext('2d');
        c2.font = font;
        c2.fillStyle = 'rgba(24,16,8,.5)';
        c2.textBaseline = 'middle';
        c2.fillText(text, 10, 40);
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;
        const h = 3.0;
        const w = Math.min(h * cv.width / cv.height, top.rect.w * 0.85);
        const pl = new THREE.Mesh(
          new THREE.PlaneGeometry(w, h),
          new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
        );
        pl.rotation.x = -Math.PI / 2;
        pl.position.set(w / 2 + 1.2, 0.12, h / 2 + 1.2);
        g.add(pl);
      }
      g.visible = false;
      this.distGroups.push(g);
      this.scene.add(g);
    }
  }

  // ── улицы, зебры, светофоры, посёлок ──────────────────────────────
  _buildInfra() {
    // посёлок планируем заранее: его участок входит в уличную сеть
    const A = Math.max(1, this.data.authors.length);
    this.hutCap = Math.min(A, 400);
    const cols = Math.ceil(Math.sqrt(this.hutCap * 1.7));
    const rows = Math.ceil(this.hutCap / cols);
    const SP = 6;
    const bbox = this.layout.bbox;
    this._vill = { x0: -cols * SP / 2, z0: bbox.z1 + 16, cols, rows, sp: SP };
    const vrect = { x: this._vill.x0 - 3, z: this._vill.z0 - 3, w: cols * SP + 6, d: rows * SP + 6 };

    const rects = [...this.layout.tops.map((t) => t.rect), vrect];
    this.graph = new StreetGraph(rects, this.layout.bbox);

    // асфальт: слитая геометрия всех рёбер (x и z на чуть разной высоте — нет z-fight на перекрёстках)
    const pos = [], idx = [];
    const quad = (x, z, w, d, y) => {
      const b = pos.length / 3;
      pos.push(x, y, z, x + w, y, z, x, y, z + d, x + w, y, z + d);
      idx.push(b, b + 2, b + 1, b + 2, b + 3, b + 1);
    };
    const RW = 3.4;
    for (const e of this.graph.edges) {
      const a = this.graph.nodes[e.a], b = this.graph.nodes[e.b];
      if (e.axis === 'x') quad(Math.min(a.x, b.x) - RW / 2, a.z - RW / 2, Math.abs(b.x - a.x) + RW, RW, 0.055);
      else quad(a.x - RW / 2, Math.min(a.z, b.z) - RW / 2, RW, Math.abs(b.z - a.z) + RW, 0.065);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    sg.setIndex(idx);
    sg.computeVertexNormals();
    this.streets = new THREE.Mesh(sg, new THREE.MeshLambertMaterial({ color: 0x4d453a }));
    this.streets.receiveShadow = this.shadows;
    this.scene.add(this.streets);

    // зебры у перекрёстков
    const zp = [], zi = [];
    const zquad = (x, z, w, d) => {
      const b = zp.length / 3;
      zp.push(x, 0.085, z, x + w, 0.085, z, x, 0.085, z + d, x + w, 0.085, z + d);
      zi.push(b, b + 2, b + 1, b + 2, b + 3, b + 1);
    };
    const zebraAt = this.graph.crossings.slice(0, 240);
    for (const ci of zebraAt) {
      const n = this.graph.nodes[ci];
      for (let k = 0; k < 4; k++) {
        if (n.adj.some((e) => e.axis === 'x')) zquad(n.x + 2.1 + k * 0.74, n.z - 1.45, 0.38, 2.9);
        if (n.adj.some((e) => e.axis === 'z')) zquad(n.x - 1.45, n.z + 2.1 + k * 0.74, 2.9, 0.38);
      }
    }
    const zg = new THREE.BufferGeometry();
    zg.setAttribute('position', new THREE.Float32BufferAttribute(zp, 3));
    zg.setIndex(zi);
    zg.computeVertexNormals();
    this.zebras = new THREE.Mesh(zg, new THREE.MeshLambertMaterial({ color: 0xd9d4c6 }));
    this.scene.add(this.zebras);

    // светофоры: столб + две головы (верхняя — состояние оси X, нижняя — оси Z)
    const cl = this.graph.crossings.slice(0, 400);
    this._lightCount = cl.length;
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 2.3, 6);
    poleGeo.translate(0, 1.15, 0);
    this.lightPoles = new THREE.InstancedMesh(poleGeo, new THREE.MeshLambertMaterial({ color: 0x474a55 }), Math.max(1, cl.length));
    this.lightHeads = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.42, 0.42, 0.42),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      Math.max(1, cl.length * 2)
    );
    const d = new THREE.Object3D(); // this._dummy создаётся позже по конструктору
    cl.forEach((ci, i) => {
      const n = this.graph.nodes[ci];
      d.position.set(n.x + 1.95, 0, n.z + 1.95);
      d.rotation.set(0, 0, 0);
      d.scale.setScalar(1);
      d.updateMatrix();
      this.lightPoles.setMatrixAt(i, d.matrix);
      d.position.y = 2.32;
      d.updateMatrix();
      this.lightHeads.setMatrixAt(i * 2, d.matrix);
      d.position.y = 1.82;
      d.updateMatrix();
      this.lightHeads.setMatrixAt(i * 2 + 1, d.matrix);
    });
    this.lightPoles.frustumCulled = this.lightHeads.frustumCulled = false;
    if (!cl.length) { this.lightPoles.count = 0; this.lightHeads.count = 0; }
    this.scene.add(this.lightPoles, this.lightHeads);
    this._setHeads('x');

    // посёлок авторов: у каждого — свой домик, крыша цвета автора
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(vrect.w, vrect.d),
      new THREE.MeshLambertMaterial({ color: 0x77855f, transparent: true, opacity: 0.55 })
    );
    plate.rotation.x = -Math.PI / 2;
    plate.position.set(0, 0.03, this._vill.z0 + rows * SP / 2);
    plate.receiveShadow = this.shadows;
    this.scene.add(plate);

    const hutGeo = new THREE.BoxGeometry(2.2, 1.5, 1.9);
    hutGeo.translate(0, 0.75, 0);
    this.huts = new THREE.InstancedMesh(hutGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), this.hutCap);
    const hrGeo = new THREE.ConeGeometry(0.74, 1, 4);
    hrGeo.rotateY(Math.PI / 4);
    hrGeo.translate(0, 0.5, 0);
    this.hutRoofs = new THREE.InstancedMesh(hrGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), this.hutCap);
    for (let i = 0; i < this.hutCap; i++) {
      this.huts.setMatrixAt(i, EPS_M);
      this.hutRoofs.setMatrixAt(i, EPS_M);
    }
    this.huts.frustumCulled = this.hutRoofs.frustumCulled = false;
    this.huts.castShadow = this.hutRoofs.castShadow = this.shadows;
    this.hutSpawned = new Uint8Array(this.hutCap);
    this.scene.add(this.huts, this.hutRoofs);
  }

  _setHeads(phase) {
    const G = new THREE.Color(0x4fdb72), R = new THREE.Color(0xe8483f);
    for (let i = 0; i < this._lightCount; i++) {
      this.lightHeads.setColorAt(i * 2, phase === 'x' ? G : R);
      this.lightHeads.setColorAt(i * 2 + 1, phase === 'z' ? G : R);
    }
    if (this.lightHeads.instanceColor) this.lightHeads.instanceColor.needsUpdate = true;
  }

  hutPosV(a) {
    const i = ((a % this.hutCap) + this.hutCap) % this.hutCap;
    const col = i % this._vill.cols, row = Math.floor(i / this._vill.cols);
    return new THREE.Vector3(this._vill.x0 + (col + 0.5) * this._vill.sp, 0, this._vill.z0 + (row + 0.7) * this._vill.sp);
  }

  spawnHut(a) {
    const i = ((a % this.hutCap) + this.hutCap) % this.hutCap;
    if (this.hutSpawned[i]) return;
    this.hutSpawned[i] = 1;
    const p = this.hutPosV(a);
    const d = this._dummy;
    d.position.set(p.x, 0, p.z - 1.6);
    d.rotation.set(0, 0, 0);
    d.scale.setScalar(1);
    d.updateMatrix();
    this.huts.setMatrixAt(i, d.matrix);
    this.huts.setColorAt(i, this._col.setHex(0xe9dfc9));
    d.position.y = 1.5;
    d.scale.set(2.6, 1.1, 2.3);
    d.updateMatrix();
    this.hutRoofs.setMatrixAt(i, d.matrix);
    this.hutRoofs.setColorAt(i, authorColor(a));
    this.huts.instanceMatrix.needsUpdate = true;
    this.hutRoofs.instanceMatrix.needsUpdate = true;
    if (this.huts.instanceColor) {
      this.huts.instanceColor.needsUpdate = true;
      this.hutRoofs.instanceColor.needsUpdate = true;
    }
  }

  // ── офис и вывеска ────────────────────────────────────────────────
  _buildBillboard() {
    const name = (this.data.repo || 'GITCITY').toUpperCase().slice(0, 24);
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d');
    const font = '900 96px "Unbounded", "IBM Plex Mono", sans-serif';
    ctx.font = font;
    cv.width = Math.min(1600, Math.ceil(ctx.measureText(name).width + 110));
    cv.height = 170;
    const c2 = cv.getContext('2d');
    c2.fillStyle = '#14161f';
    c2.fillRect(0, 0, cv.width, cv.height);
    c2.strokeStyle = '#ffb454';
    c2.lineWidth = 10;
    c2.strokeRect(5, 5, cv.width - 10, cv.height - 10);
    c2.font = font;
    c2.fillStyle = '#ffb454';
    c2.textAlign = 'center';
    c2.textBaseline = 'middle';
    c2.fillText(name, cv.width / 2, cv.height / 2 + 6);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const ph = 2.4;
    const pw = clamp(ph * cv.width / cv.height, 5, 18);
    const g = new THREE.Group();
    // две панели спина к спине: текст не зеркалится ни с одной стороны (материал самосветится — видно ночью)
    const pmat = new THREE.MeshBasicMaterial({ map: tex });
    for (const ry of [0, Math.PI]) {
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), pmat);
      panel.position.y = 1.0 + ph / 2;
      panel.rotation.y = ry;
      panel.position.z = ry === 0 ? 0.05 : -0.05;
      g.add(panel);
    }
    const legMat = new THREE.MeshLambertMaterial({ color: 0x474a55 });
    for (const sx of [-pw * 0.33, pw * 0.33]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.0, 6), legMat);
      leg.position.set(sx, 0.5, 0);
      g.add(leg);
    }
    g.visible = false;
    this.billboard = g;
    this._bbTarget = new THREE.Vector3();
    this.scene.add(g);
  }

  _recomputeOffice() {
    this._officeDirty = false;
    let best = -1, bh = 0.01;
    for (let i = 0; i < this.targetH.length; i++) {
      if (this.spawned[i] && !this.dying[i] && this.targetH[i] > bh) { bh = this.targetH[i]; best = i; }
    }
    this.officeId = best;
    this._aimBillboard();
  }

  _aimBillboard(snap) {
    if (this.officeId < 0) { this.billboard.visible = false; return; }
    this.billboard.visible = true;
    this._bbTarget.set(this.layout.posX[this.officeId], this.targetH[this.officeId], this.layout.posZ[this.officeId]);
    if (snap) this.billboard.position.copy(this._bbTarget);
  }

  officeSpot(a) {
    if (this.officeId < 0) return this.hutPosV(a); // города ещё нет — житель остаётся дома
    const ang = hash01(a * 13 + 7) * Math.PI * 2;
    return this.lotOf(this.officeId).add(new THREE.Vector3(Math.cos(ang) * LOT * 0.6, 0, Math.sin(ang) * LOT * 0.6));
  }

  // ── маршруты и поездки ────────────────────────────────────────────
  routeFor(p, q) {
    return this.graph.route(p.x, p.z, q.x, q.z);
  }

  // поколение поездки: поздний onArrive устаревшей машины не должен телепортировать жителя
  _commuteSeq(a) {
    const s = (this._commuteGen.get(a) || 0) + 1;
    this._commuteGen.set(a, s);
    this.cars.removeByTag('m' + a); // встречная машина того же автора снимается с маршрута
    return s;
  }

  // возвращает true, если поездка реально поехала машиной (single-day тогда вернётся сам)
  commuteArrive(a, live, singleDay) {
    const person = this.ensurePerson(a);
    this.spawnHut(a);
    if (!live || this.officeId < 0 || this.cars.countByTag('m') > 60) {
      if (live) { person.setPos(this.officeSpot(a)); person.doPulse(); }
      return false;
    }
    const seq = this._commuteSeq(a);
    const hut = this.hutPosV(a);
    const office = this.lotOf(this.officeId);
    person.group.visible = false;
    this.cars.spawn(this.routeFor(hut, office), person.color, {
      tag: 'm' + a,
      onArrive: () => {
        if (this._commuteGen.get(a) !== seq) return;
        person.group.visible = true;
        person.setPos(this.officeSpot(a));
        person.doPulse();
        if (singleDay) this.commuteLeave(a, true); // заехал на секундочку — и домой
      },
    });
    return true;
  }

  commuteLeave(a, live) {
    const person = this.ensurePerson(a);
    if (!live || this.cars.countByTag('m') > 60) {
      if (live) { person.group.visible = true; person.setPos(this.hutPosV(a)); }
      return;
    }
    const seq = this._commuteSeq(a);
    const from = person.group.position.clone();
    person.group.visible = false;
    this.cars.spawn(this.routeFor(from, this.hutPosV(a)), person.color, {
      tag: 'm' + a,
      delay: 0.4,
      onArrive: () => {
        if (this._commuteGen.get(a) !== seq) return;
        person.group.visible = true;
        person.setPos(this.hutPosV(a));
      },
    });
  }

  // курьер: правки приехали из офиса к зданию
  courier(a, fileId) {
    if (this.officeId < 0 || this.cars.countByTag('c') > 70) return;
    const to = this.lotOf(fileId);
    this.cars.spawn(this.routeFor(this.lotOf(this.officeId), to), authorColor(a), {
      tag: 'c',
      onArrive: () => {
        if (this.dispH[fileId] > 0.1) this.puffAt(to.x, 1.0, to.z);
      },
    });
  }

  // фоновый трафик по сильнейшим связям
  updateAmbientRoutes(aliveNow) {
    const top = this.activePairs
      .filter((p) => aliveNow[p.a] && aliveNow[p.b])
      .sort((p, q) => q.n - p.n)
      .slice(0, 24);
    const want = new Set(top.map((p) => 'a:' + (p.a * 1048576 + p.b)));
    this.cars.cars = this.cars.cars.filter((c) => !c.tag.startsWith('a:') || want.has(c.tag));
    for (const p of top) {
      const tag = 'a:' + (p.a * 1048576 + p.b);
      if (this.cars.cars.some((c) => c.tag === tag)) continue;
      let route = this._routeCache.get(tag);
      if (!route) {
        const A = this.lotOf(p.a), B = this.lotOf(p.b);
        route = this.routeFor(A, B);
        if (this._routeCache.size < 4000) this._routeCache.set(tag, route);
      }
      const col = new THREE.Color().setHSL(hash01(p.a * 3 + p.b), 0.25, 0.62);
      this.cars.spawn({ pts: route.pts.map((v) => v.clone()), flags: [...route.flags] }, col, { loop: true, tag, delay: hash01(p.b) * 2 });
    }
  }

  // ── день и ночь ───────────────────────────────────────────────────
  _dayNight(dt) {
    const lc = player ? player.lastCommit() : null;
    let target = 0;
    if (lc) {
      const h = (((lc.t % 86400) + 86400) % 86400) / 3600;
      if (h >= 8.5 && h < 18.5) target = 0;
      else if (h >= 21.5 || h < 5.5) target = 1;
      else if (h >= 18.5) target = (h - 18.5) / 3;
      else target = 1 - (h - 5.5) / 3;
    }
    if (params.has('night')) { target = 1; this.nightF = 1; }      // ?night — принудительная ночь (отладка/скриншоты)
    else if (params.has('day')) { target = 0; this.nightF = 0; }   // ?day — принудительный день
    this.nightF += (target - this.nightF) * Math.min(1, dt * 0.9);
    const f = this.nightF;
    this.sun.intensity = lerp(1.6, 0.32, f);
    this.sun.color.lerpColors(City.C_DAY, City.C_NIGHT, f);
    this.hemi.intensity = lerp(1.15, 0.42, f);
    this.buildings.material.emissive.setRGB(0.19 * f, 0.14 * f, 0.055 * f); // тёплая подсветка окон, цвета не выжигаем
    this.cars.bodyMat.emissive.setRGB(0.3 * f, 0.28 * f, 0.2 * f);
    if (Math.abs(f - (this._lastSky || 0)) > 0.012) {
      this._lastSky = f;
      const sky = document.getElementById('skyNight');
      if (sky) sky.style.opacity = f.toFixed(3);
    }
  }

  _initPuffs() {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const ctx = cv.getContext('2d');
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,244,224,.9)');
    g.addColorStop(1, 'rgba(255,244,224,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.puffs = [];
    for (let i = 0; i < 40; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false }));
      sp.visible = false;
      this.scene.add(sp);
      this.puffs.push({ sp, life: 1 });
    }
    this._puffIdx = 0;
  }

  puffAt(x, y, z) {
    const p = this.puffs[this._puffIdx = (this._puffIdx + 1) % this.puffs.length];
    p.life = 0;
    p.sp.visible = true;
    p.sp.position.set(x + (hash01(this._puffIdx) - 0.5), y, z + (hash01(this._puffIdx + 9) - 0.5));
  }

  lotOf(id) {
    return new THREE.Vector3(this.layout.posX[id], 0, this.layout.posZ[id]);
  }

  _ensureSpawn(id) {
    if (this.spawned[id]) return;
    this.spawned[id] = 1;
    this.wArr[id] = 2.2 + hash01(id * 7 + 3) * 0.6;
    this.dArr[id] = 2.2 + hash01(id * 13 + 5) * 0.6;
    const di = this.layout.distOfFile[id];
    const top = this.layout.tops[di];
    const c = colorForFile(id, this.data.files[id].p, top ? top.hueShift : 0);
    const s0 = id * this.slots;
    this.buildings.setColorAt(s0, c);
    if (!this.simple) {
      // верхние секции чуть светлее — читается силуэт
      this.buildings.setColorAt(s0 + 1, this._col.copy(c).multiplyScalar(1.07));
      this.buildings.setColorAt(s0 + 2, this._col.copy(c).multiplyScalar(1.14));
    }
    this.roofs.setColorAt(id, this._col.copy(c).multiplyScalar(0.55));
    if (this.buildings.instanceColor.usage !== THREE.DynamicDrawUsage) {
      // атрибут создаётся лениво первым setColorAt со StaticDrawUsage, а пишем мы в него весь плейбек
      this.buildings.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.roofs.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    this.buildings.instanceColor.needsUpdate = true;
    this.roofs.instanceColor.needsUpdate = true;
    // район проявляется с первым домом, город растёт на глазах
    const g = this.distGroups[di];
    if (g && !g.visible) {
      g.visible = true;
      this._expandBounds(top.rect);
    }
  }

  _expandBounds(r) {
    const b = this.bounds;
    if (!b) this.bounds = { x0: r.x, x1: r.x + r.w, z0: r.z, z1: r.z + r.d };
    else {
      b.x0 = Math.min(b.x0, r.x);
      b.x1 = Math.max(b.x1, r.x + r.w);
      b.z0 = Math.min(b.z0, r.z);
      b.z1 = Math.max(b.z1, r.z + r.d);
    }
  }

  setSize(id, lines, live) {
    this._ensureSpawn(id);
    // лёгкий детерминированный разброс высот: ряды одинаковых файлов не сливаются в забор
    const h = heightFor(lines) * (0.94 + hash01(id * 3 + 7) * 0.12);
    const prev = this.targetH[id];
    const grew = h > prev + 0.4;
    this.dying[id] = 0;
    this.targetH[id] = h;
    // офис компании — самое высокое здание: вывеска переезжает за лидером
    if (this.officeId < 0) {
      this.officeId = id;
      this._aimBillboard(true);
    } else if (id !== this.officeId && h > this.targetH[this.officeId]) {
      this.officeId = id;
      this._aimBillboard();
    } else if (id === this.officeId) {
      if (h < prev - 0.01) this._officeDirty = true; // офис усох — переизбираем лидера
      this._aimBillboard();
    }
    this.animSet.add(id);
    if (live && grew && this.dispH[id] > 0.1) this.puffAt(this.layout.posX[id], this.dispH[id] + 0.6, this.layout.posZ[id]);
  }

  demolish(id) {
    if (!this.spawned[id]) return;
    this.dying[id] = 1;
    this.targetH[id] = 0;
    this.animSet.add(id);
    if (id === this.officeId) this._officeDirty = true;
  }

  notePairs(ids) {
    const list = ids.length > PAIR_LIMIT ? ids.slice(0, PAIR_LIMIT) : ids;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = Math.min(list[i], list[j]), b = Math.max(list[i], list[j]);
        const key = a * 1048576 + b;
        let p = this.pairs.get(key);
        if (!p) {
          if (this.pairs.size >= 2000000) continue; // предохранитель по памяти на гигантских историях
          p = { a, b, n: 0, active: false };
          this.pairs.set(key, p);
        }
        p.n++;
        if (p.n === 2) { p.active = true; this.activePairs.push(p); this.routesDirty = true; }
        else if (p.active && p.n % 8 === 0) this.routesDirty = true;
      }
    }
  }

  resetPairs() {
    this.pairs.clear();
    this.activePairs = [];
    this.routesDirty = true;
  }


  ensurePerson(a) {
    let p = this.persons.get(a);
    if (!p) {
      // при тысячах авторов именные таблички задушат рендер — оставляем только фигурки
      const withLabel = this.data.authors.length <= 1200;
      p = new Person(this.scene, a, this.data.authors[a] ? this.data.authors[a].n : '?', withLabel);
      this.spawnHut(a);
      p.setPos(this.hutPosV(a)); // новый житель начинает у своего домика в посёлке
      this.persons.set(a, p);
    }
    return p;
  }

  personSpotFor(a, id) {
    const ang = hash01(a * 31 + id) * Math.PI * 2;
    return this.lotOf(id).add(new THREE.Vector3(Math.cos(ang) * LOT * 0.55, 0, Math.sin(ang) * LOT * 0.55));
  }

  _slot(slot, x, z, y0, y1, sw, sd) {
    const d = this._dummy;
    d.position.set(x, y0, z);
    d.rotation.set(0, 0, 0);
    d.scale.set(sw, Math.max(y1 - y0, 0.02), sd);
    d.updateMatrix();
    this.buildings.setMatrixAt(slot, d.matrix);
  }

  // силуэт по «классу»: сарай/дом с крышей → многоэтажка с карнизом →
  // башня с уступом → небоскрёб из трёх секций с антенной
  _writeBuilding(id, h) {
    const d = this._dummy;
    const x = this.layout.posX[id], z = this.layout.posZ[id];
    const w = this.wArr[id], dd = this.dArr[id];
    const s0 = id * this.slots;
    const dead = h <= 0.02;
    let antenna = 0;

    if (dead) {
      this.buildings.setMatrixAt(s0, EPS_M);
      if (!this.simple) {
        this.buildings.setMatrixAt(s0 + 1, EPS_M);
        this.buildings.setMatrixAt(s0 + 2, EPS_M);
      }
    } else if (this.simple || h <= ROOF_MAX) {
      this._slot(s0, x, z, 0, h, w, dd);
      if (!this.simple) {
        // разнообразие малышей: труба на крыше или пристройка сбоку
        const v1 = hash01(id * 5 + 11), v2 = hash01(id * 9 + 23);
        if (v1 < 0.38 && !this.dying[id]) {
          this._slot(s0 + 1, x + w * 0.24, z + dd * 0.18, h * 0.55, h + 0.7 + v1, 0.3, 0.3);
        } else {
          this.buildings.setMatrixAt(s0 + 1, EPS_M);
        }
        if (v2 < 0.4 && !this.dying[id]) {
          const sx = v2 < 0.2 ? 1 : -1;
          this._slot(s0 + 2, x + sx * w * 0.52, z - dd * 0.12, 0, Math.max(0.7, h * 0.45), w * 0.45, dd * 0.6);
        } else {
          this.buildings.setMatrixAt(s0 + 2, EPS_M);
        }
      }
    } else if (h <= 10) {
      this._slot(s0, x, z, 0, h - 0.14, w, dd);
      this._slot(s0 + 1, x, z, h - 0.14, h, w * 1.09, dd * 1.09);
      // будка лифта/вентиляции на части крыш
      if (hash01(id * 7 + 31) < 0.5 && !this.dying[id]) {
        this._slot(s0 + 2, x - w * 0.18, z + dd * 0.15, h, h + 0.6, w * 0.3, dd * 0.3);
      } else {
        this.buildings.setMatrixAt(s0 + 2, EPS_M);
      }
    } else if (h <= 20) {
      this._slot(s0, x, z, 0, h * 0.72, w, dd);
      this._slot(s0 + 1, x, z, h * 0.72, h - 0.12, w * 0.74, dd * 0.74);
      this._slot(s0 + 2, x, z, h - 0.12, h, w * 0.82, dd * 0.82);
      if (hash01(id * 11 + 3) < 0.28) antenna = Math.max(1.1, h * 0.08);
    } else {
      this._slot(s0, x, z, 0, h * 0.6, w, dd);
      this._slot(s0 + 1, x, z, h * 0.6, h * 0.86, w * 0.78, dd * 0.78);
      this._slot(s0 + 2, x, z, h * 0.86, h, w * 0.56, dd * 0.56);
      antenna = Math.max(1.4, h * 0.1);
    }

    if (!dead && h <= ROOF_MAX && !this.dying[id]) {
      d.position.set(x, h, z);
      d.rotation.set(0, 0, 0);
      d.scale.set(w * 1.14, clamp(0.5 + h * 0.22, 0.6, 1.5), dd * 1.14);
      d.updateMatrix();
      this.roofs.setMatrixAt(id, d.matrix);
    } else {
      this.roofs.setMatrixAt(id, EPS_M);
    }
    if (!this.simple) {
      if (antenna > 0) {
        d.position.set(x, h, z);
        d.rotation.set(0, 0, 0);
        d.scale.set(1, antenna, 1);
        d.updateMatrix();
        this.antennas.setMatrixAt(id, d.matrix);
      } else {
        this.antennas.setMatrixAt(id, EPS_M);
      }
    }
  }

  update(dt) {
    this.controls.updateKeys(dt);
    // камера следит за ростом города, пока пользователь сам её не тронул
    if (!this.controls.userTouched && this.bounds) {
      const b = this.bounds;
      const ext = Math.max(b.x1 - b.x0, b.z1 - b.z0);
      const tz = clamp(ext * 0.62 + 16, 22, 880);
      const k = 1 - Math.exp(-dt * 1.7);
      const c = this.controls;
      c.zoom += (tz - c.zoom) * k;
      c.target.x += ((b.x0 + b.x1) / 2 - c.target.x) * k;
      c.target.z += ((b.z0 + b.z1) / 2 - c.target.z) * k;
      c.apply();
    }
    if (this.animSet.size) {
      const k = 1 - Math.exp(-dt * 7);
      for (const id of this.animSet) {
        const t = this.targetH[id];
        let h = this.dispH[id] + (t - this.dispH[id]) * k;
        if (Math.abs(t - h) < 0.015) {
          h = t;
          this.animSet.delete(id);
        }
        this.dispH[id] = h;
        this._writeBuilding(id, h);
      }
      this.buildings.instanceMatrix.needsUpdate = true;
      this.roofs.instanceMatrix.needsUpdate = true;
      this.antennas.instanceMatrix.needsUpdate = true;
    }
    for (const p of this.persons.values()) p.update(dt, this._phase);
    for (const p of this.puffs) {
      if (!p.sp.visible) continue;
      p.life += dt;
      if (p.life >= 0.55) { p.sp.visible = false; continue; }
      const s = 1 + p.life * 6;
      p.sp.scale.set(s, s, 1);
      p.sp.position.y += dt * 2.2;
      p.sp.material.opacity = 0.5 * (1 - p.life / 0.55);
    }
    // светофоры: 4.3с зелёный X → пауза → 4.1с зелёный Z → пауза
    this._lightClock += dt;
    const cyc = this._lightClock % 9;
    const ph = cyc < 4.3 ? 'x' : (cyc < 4.6 ? null : (cyc < 8.7 ? 'z' : null));
    if (ph !== this._phase) {
      this._phase = ph;
      this.cars.lightPhase = ph;
      this._setHeads(ph); // null = межфазная пауза, обе головы красные
    }
    this.cars.update(dt);

    this._routeTimer += dt;
    if (this.routesDirty && this._routeTimer > 2.2 && player) {
      this._routeTimer = 0;
      this.routesDirty = false;
      this.updateAmbientRoutes(player.aliveNow);
    }
    if (this._officeDirty) this._recomputeOffice();
    if (this.billboard.visible) {
      this.billboard.position.lerp(this._bbTarget, 1 - Math.exp(-dt * 2.5));
      this.billboard.rotation.y += dt * 0.25;
    }
    this._dayNight(dt);
  }

  snapAll() {
    for (let id = 0; id < this.dispH.length; id++) {
      if (!this.spawned[id]) continue;
      this.dispH[id] = this.targetH[id];
      this._writeBuilding(id, this.dispH[id]);
    }
    this.animSet.clear();
    this.buildings.instanceMatrix.needsUpdate = true;
    this.roofs.instanceMatrix.needsUpdate = true;
    this.antennas.instanceMatrix.needsUpdate = true;
    this.cars.clear();
    this.routesDirty = true;
    this._routeTimer = 99; // после перемотки фоновый трафик выезжает сразу
    this._recomputeOffice();
    this._aimBillboard(true);
    if (!this.controls.userTouched) this.fitCurrent(true);
  }

  resetBuildings() {
    this.targetH.fill(0);
    this.dispH.fill(0);
    this.spawned.fill(0);
    this.dying.fill(0);
    this.animSet.clear();
    for (let i = 0; i < this.dispH.length * this.slots; i++) this.buildings.setMatrixAt(i, EPS_M);
    for (let i = 0; i < this.dispH.length; i++) this.roofs.setMatrixAt(i, EPS_M);
    for (let i = 0; i < this.antennas.count; i++) this.antennas.setMatrixAt(i, EPS_M);
    this.buildings.instanceMatrix.needsUpdate = true;
    this.roofs.instanceMatrix.needsUpdate = true;
    this.antennas.instanceMatrix.needsUpdate = true;
    for (const p of this.persons.values()) p.dispose(this.scene);
    this.persons.clear();
    this.resetPairs();
    for (const g of this.distGroups) g.visible = false;
    this.bounds = null;
    for (let i = 0; i < this.hutCap; i++) {
      this.huts.setMatrixAt(i, EPS_M);
      this.hutRoofs.setMatrixAt(i, EPS_M);
    }
    this.hutSpawned.fill(0);
    this.huts.instanceMatrix.needsUpdate = true;
    this.hutRoofs.instanceMatrix.needsUpdate = true;
    this.cars.clear();
    this._commuteGen.clear();
    this.officeId = -1;
    this._officeDirty = false;
    this.billboard.visible = false;
  }

  setNamesVisible(v) {
    labelsVisible = v;
    for (const p of this.persons.values()) if (p.label) p.label.visible = v;
  }
  setRoadsVisible(v) { this.cars.setVisible(v); }

  // подогнать камеру под текущие границы города (или под весь город, если он пуст)
  fitCurrent(snap) {
    const b = this.bounds;
    const ext = b ? Math.max(b.x1 - b.x0, b.z1 - b.z0) : this.layout.side;
    const cx = b ? (b.x0 + b.x1) / 2 : 0;
    const cz = b ? (b.z0 + b.z1) / 2 : 0;
    if (snap) {
      this.controls.target.set(cx, 0, cz);
      this.controls.zoom = clamp(ext * 0.62 + 16, 22, 880);
      this.controls.apply();
    }
  }

  fit() {
    // двойной клик: показать всё построенное и снова следить за ростом
    this.controls.userTouched = false;
    this.fitCurrent(true);
  }

  destroy() {
    this.controls.dispose();
    // dispose() самих InstancedMesh освобождает GL-буферы instanceMatrix/instanceColor,
    // dispose() света — render target теневой карты; geometry.dispose() их не касается
    this.buildings.dispose();
    this.roofs.dispose();
    this.antennas.dispose();
    this.huts.dispose();
    this.hutRoofs.dispose();
    this.lightPoles.dispose();
    this.lightHeads.dispose();
    this.cars.dispose();
    this.sun.dispose();
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of ms) { if (m.map) m.map.dispose(); m.dispose(); }
      }
    });
  }
}

// ────────────────────────────── плеер ──────────────────────────────
class Player {
  constructor(city, data) {
    this.city = city;
    this.commits = data.commits;
    this.N = this.commits.length;
    this.cursor = 0;
    this.applied = 0;
    this.playing = false;
    this.speed = 8;
    this.finishedToast = false;
    const n = data.files.length;
    this.sizesNow = new Float64Array(n);
    this.aliveNow = new Uint8Array(n);
    this.authorsSeen = new Set();
    this.stats = { files: 0, lines: 0, authors: 0 };

    // рабочий день: бит 1 — первый коммит автора в этот день (приезд),
    // бит 2 — последний (отъезд домой); один коммит за день = оба бита
    this.dayFlags = new Uint8Array(this.N);
    this.atWork = new Uint8Array(Math.max(1, data.authors.length));
    this.lastSpot = new Map();
    const cur = new Map();
    this.commits.forEach((c, i) => {
      const day = Math.floor((Number(c.t) || 0) / 86400);
      const st = cur.get(c.a);
      if (!st || st.day !== day) {
        this.dayFlags[i] |= 1;
        if (st) this.dayFlags[st.idx] |= 2;
        cur.set(c.a, { day, idx: i });
      } else {
        st.idx = i;
      }
    });
    for (const st of cur.values()) this.dayFlags[st.idx] |= 2;
  }

  _apply(c, idx, live) {
    const city = this.city;
    const changes = Array.isArray(c.f) ? c.f : [];
    const ids = []; // валидные id этого коммита — для дорожек и фокуса
    for (const ch of changes) {
      if (!Array.isArray(ch)) continue;
      const id = ch[0];
      let size = ch[1];
      if (!Number.isInteger(id) || id < 0 || id >= this.sizesNow.length) continue;
      if (!Number.isFinite(size) || size < 0) size = 0;
      this.stats.lines += size - this.sizesNow[id];
      this.sizesNow[id] = size;
      if (!this.aliveNow[id]) { this.aliveNow[id] = 1; this.stats.files++; }
      city.setSize(id, size, live);
      ids.push(id);
    }
    if (Array.isArray(c.d)) for (const id of c.d) {
      if (!Number.isInteger(id) || id < 0 || id >= this.sizesNow.length || !this.aliveNow[id]) continue;
      this.stats.lines -= this.sizesNow[id];
      this.sizesNow[id] = 0;
      this.aliveNow[id] = 0;
      this.stats.files--;
      city.demolish(id);
    }
    if (ids.length > 1) city.notePairs(ids);
    this.authorsSeen.add(c.a);
    this.stats.authors = this.authorsSeen.size;

    const person = city.ensurePerson(c.a);
    const fl = this.dayFlags[idx] || 0;
    const a = c.a;
    let commuteChained = false;
    if ((fl & 1) && a >= 0 && a < this.atWork.length) {
      this.atWork[a] = 1;
      commuteChained = city.commuteArrive(a, live, (fl & 2) !== 0); // приехал из посёлка в офис
    }
    const focus = ids.length ? ids[0]
      : (Array.isArray(c.d) && Number.isInteger(c.d[0]) && c.d[0] >= 0 && c.d[0] < this.sizesNow.length ? c.d[0] : -1);
    if (focus >= 0) {
      const spot = city.personSpotFor(a, focus);
      this.lastSpot.set(a, spot.clone());
      if (live && person.group.visible) {
        if (person.group.position.distanceTo(spot) > 18) {
          person.walkPath(city.routeFor(person.group.position, spot), 6.5 + hash01(a * 3) * 2);
        } else {
          person.walkTo(spot, clamp(0.5 / Math.max(1, this.speed / 8), 0.12, 0.55));
        }
      } else if (!live) {
        person.setPos(spot);
      }
      if (live) city.courier(a, focus); // курьер везёт правки из офиса
    }
    if ((fl & 2) && a >= 0 && a < this.atWork.length) {
      this.atWork[a] = 0;
      // конец рабочего дня — домой; single-day без машины тоже должен вернуться
      if (!(fl & 1) || !commuteChained) city.commuteLeave(a, live);
    }
    if (live) person.doPulse();
  }

  tick(dt) {
    if (!this.playing) return;
    this.cursor = Math.min(this.cursor + dt * this.speed, this.N);
    const target = Math.floor(this.cursor);
    const batch = target - this.applied;
    const live = batch <= 10 && this.speed <= 45;
    while (this.applied < target) {
      this._apply(this.commits[this.applied], this.applied, live);
      this.applied++;
    }
    if (batch > 0 && !live) this.placePersons(); // быстрая прокрутка: без анимаций, но по правильным местам
    if (batch > 0) uiCommitChanged();
    if (this.applied >= this.N) {
      this.playing = false;
      uiPlayState();
      uiCommitChanged(true); // финальное состояние UI, минуя 90-мс троттлинг
      if (!this.finishedToast) {
        this.finishedToast = true;
        toast('Город построен! 🎉 Крутите камеру и наводите на дома.', true);
      }
    }
  }

  jumpTo(k) {
    k = clamp(Math.round(k), 0, this.N);
    if (k < this.applied) {
      this.sizesNow.fill(0);
      this.aliveNow.fill(0);
      this.authorsSeen.clear();
      this.stats = { files: 0, lines: 0, authors: 0 };
      this.atWork.fill(0);
      this.lastSpot.clear();
      this.city.resetBuildings();
      this.applied = 0;
    }
    while (this.applied < k) {
      this._apply(this.commits[this.applied], this.applied, false);
      this.applied++;
    }
    this.cursor = k;
    this.city.snapAll();
    this.placePersons();
    uiCommitChanged(true);
  }

  // люди по местам: кто «на работе» — у последнего здания/офиса, остальные — дома в посёлке
  placePersons() {
    for (const [a, p] of this.city.persons) {
      p.group.visible = true;
      p.path = null;
      if (a < this.atWork.length && this.atWork[a]) {
        p.setPos(this.lastSpot.get(a) || this.city.officeSpot(a));
      } else {
        p.setPos(this.city.hutPosV(a));
      }
    }
  }

  step(delta) {
    this.playing = false;
    uiPlayState();
    this.jumpTo(this.applied + delta);
  }

  lastCommit() {
    return this.applied > 0 ? this.commits[this.applied - 1] : null;
  }
}

// ────────────────────────────── глобальное состояние ──────────────────────────────
let renderer = null;
let city = null;
let player = null;
let DATA = null;

function ensureRenderer() {
  if (renderer) return true;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch (e) {
    toast('WebGL недоступен в этом браузере — город построить не получится.');
    return false;
  }
  const lite = new URLSearchParams(location.search).has('selftest');
  renderer.setPixelRatio(lite ? 1 : Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = !lite;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  $('#stage').appendChild(renderer.domElement);
  return true;
}

// ────────────────────────────── UI ──────────────────────────────
const elTimeline = $('#timeline'), elSpeed = $('#speed'), elDate = $('#date'),
  elCommitNo = $('#commitNo'), elTicker = $('#ticker'), elPlay = $('#btnPlay'),
  elStFiles = $('#stFiles'), elStAuthors = $('#stAuthors'), elStLines = $('#stLines'),
  elTip = $('#tip');

let toastTimer = 0;
function toast(msg, ok) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('ok', !!ok);
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 4200);
}

function setFill(input) {
  const pct = (input.value - input.min) / Math.max(1, input.max - input.min) * 100;
  input.style.setProperty('--fill', pct + '%');
}

function speedFromSlider(v) { return 0.2 * Math.pow(2000, v / 100); }
function uiSpeed() {
  const s = speedFromSlider(+elSpeed.value);
  if (player) player.speed = s;
  $('#speedVal').textContent = '×' + (s < 10 ? s.toFixed(1) : Math.round(s));
  setFill(elSpeed);
}

function uiPlayState() {
  elPlay.textContent = player && player.playing ? '⏸' : '▶';
}

let tickerTimer = 0, statsTimer = 0, timelineDrag = false;
function uiCommitChanged(force) {
  const now = performance.now();
  if (!force && now - tickerTimer < 90) return;
  tickerTimer = now;
  const c = player.lastCommit();
  if (c) {
    elTicker.innerHTML = '';
    const h = document.createElement('span'); h.className = 'h'; h.textContent = '#' + c.h.slice(0, 7) + ' · ';
    const a = document.createElement('span'); a.className = 'a';
    a.textContent = DATA.authors[c.a] ? DATA.authors[c.a].n : '?';
    const m = document.createElement('span'); m.textContent = ' — ' + c.m;
    elTicker.append(h, a, m);
    elDate.textContent = fmtDate(c.t);
  } else {
    elTicker.innerHTML = '<span class="h">—</span>';
    elDate.textContent = player.N ? fmtDate(player.commits[0].t) : '—';
  }
  elCommitNo.textContent = fmtInt(player.applied) + ' / ' + fmtInt(player.N);
  if (!timelineDrag) {
    elTimeline.value = player.applied;
    setFill(elTimeline);
  }
}

function uiStats() {
  if (!player) return;
  elStFiles.textContent = fmtInt(player.stats.files);
  elStAuthors.textContent = fmtInt(player.stats.authors);
  elStLines.textContent = fmtInt(Math.max(0, Math.round(player.stats.lines)));
}

function buildLegend(data) {
  const counts = new Map();
  for (const f of data.files) {
    const e = extOf(f.p) || '·';
    counts.set(e, (counts.get(e) || 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 9);
  const legend = $('#legend');
  legend.querySelectorAll('.row').forEach((r) => r.remove());
  for (const [ext, cnt] of top) {
    const row = document.createElement('div');
    row.className = 'row';
    const sw = document.createElement('div');
    sw.className = 'sw';
    sw.style.background = '#' + colorForExt(ext === '·' ? '' : ext).getHexString();
    const lb = document.createElement('span');
    lb.textContent = (ext === '·' ? 'без расширения' : '.' + ext) + ' — ' + fmtInt(cnt);
    row.append(sw, lb);
    legend.appendChild(row);
  }
}

// подсказка при наведении на дом
const ray = new THREE.Raycaster();
let tipTimer = 0;
function onHover(e) {
  if (!city || !player || city.data.files.length > 20000) return;
  const now = performance.now();
  if (now - tipTimer < 70) return;
  tipTimer = now;
  if (e.buttons) { elTip.style.display = 'none'; return; }
  const r = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, city.camera);
  const hits = ray.intersectObject(city.buildings, false);
  let shown = false;
  for (const hit of hits) {
    if (hit.instanceId === undefined) continue;
    const id = Math.floor(hit.instanceId / city.slots); // у дома до 3 секций-инстансов
    if (city.dispH[id] < 0.05) continue;
    elTip.querySelector('.p').textContent = city.data.files[id].p;
    elTip.querySelector('.s').textContent = fmtInt(Math.round(player.sizesNow[id])) + ' строк';
    elTip.style.display = 'block';
    elTip.style.left = Math.min(innerWidth - 280, e.clientX + 16) + 'px';
    elTip.style.top = (e.clientY + 18) + 'px';
    shown = true;
    break;
  }
  if (!shown) elTip.style.display = 'none';
}

// ────────────────────────────── загрузка данных ──────────────────────────────
function validate(data) {
  if (!data || data.v !== 1 || !Array.isArray(data.files) || !Array.isArray(data.commits) || !Array.isArray(data.authors)) {
    throw new Error('Это не похоже на файл GitCity. Сгенерируйте gitcity.json генератором gitcity.mjs.');
  }
  if (!data.commits.length) throw new Error('В файле нет ни одного коммита.');
}

function loadData(data) {
  validate(data);
  if (!ensureRenderer()) return;
  const layout = buildLayout(data.files, data.commits); // считаем ДО сноса старого города: бросит — старый уцелеет
  if (city) { city.destroy(); city = null; player = null; }

  DATA = data;
  city = new City($('#stage'), data, layout);
  player = new Player(city, data);
  city.setRoadsVisible($('#tglRoads').classList.contains('on'));

  $('#repoLabel').innerHTML = '';
  const b = document.createElement('b');
  b.textContent = data.repo || 'репозиторий';
  $('#repoLabel').append(b, ' @ ' + (data.ref || 'HEAD'));

  elTimeline.max = player.N;
  elTimeline.value = 0;
  setFill(elTimeline);
  buildLegend(data);
  uiSpeed();
  uiStats();
  uiCommitChanged(true);

  $('#start').classList.add('off');
  $('#hud').classList.add('on');

  player.playing = true;
  uiPlayState();
}

function loadFile(file) {
  if (!file) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      loadData(JSON.parse(rd.result));
      toast('Город «' + (DATA.repo || '?') + '» строится: ' + fmtInt(player.N) + ' коммитов', true);
    } catch (e) {
      toast('Не удалось прочитать файл: ' + e.message);
    }
  };
  rd.onerror = () => toast('Не удалось прочитать файл.');
  rd.readAsText(file);
}

// ────────────────────────────── демо-данные ──────────────────────────────
function makeDemoData() {
  const rnd = mulberry32(20260611);
  const authors = ['Аня Соколова', 'Борис Ким', 'Света Ёлкина', 'Дима Орлов', 'Лена Шумова'].map((n) => ({ n }));
  const tree = {
    'src/core': ['engine.js', 'scene.js', 'loader.js', 'math.js', 'events.js', 'state.js'],
    'src/ui': ['app.jsx', 'panel.jsx', 'button.jsx', 'modal.jsx', 'theme.css', 'styles.css'],
    'src/ui/widgets': ['chart.jsx', 'table.jsx', 'tooltip.jsx', 'tabs.jsx'],
    'src/utils': ['fmt.js', 'http.js', 'cache.js', 'log.js'],
    'server/api': ['routes.go', 'auth.go', 'users.go', 'posts.go', 'middleware.go'],
    'server/db': ['schema.sql', 'migrate.go', 'models.go'],
    'tests': ['core.test.js', 'api.test.js', 'ui.test.js', 'e2e.test.js'],
    'docs': ['README.md', 'guide.md', 'api.md'],
    'assets': ['logo.svg', 'icons.svg', 'screen.png'],
  };
  const pool = [];
  for (const [dir, names] of Object.entries(tree)) for (const nm of names) pool.push(dir + '/' + nm);
  pool.push('package.json', '.gitignore', 'Makefile');

  const msgs = [
    'init проекта', 'feat: новая панель настроек', 'fix: опечатка в роутере', 'refactor: вынес утилиты',
    'docs: дополнил гайд', 'tests: покрытие апи', 'css: подвинул кнопку на 1px', 'hotfix: прод упал 🔥',
    'feat: тёмная тема', 'chore: обновил зависимости', 'perf: кеш запросов', 'fix: гонка в загрузчике',
    '🚀 релиз 1.0', 'feat: авторизация', 'fix: миграция базы', 'refactor: разбил модалку',
    'feat: график на дашборде', 'fix: утечка памяти', 'docs: README', 'merge: ветка feature/auth',
  ];

  const files = [];
  const idOf = new Map();
  const sizes = new Map();
  const commits = [];
  let t = Math.floor(Date.UTC(2023, 0, 9, 10) / 1000);
  const dirs = Object.keys(tree);

  const ensure = (p) => {
    let id = idOf.get(p);
    if (id === undefined) { id = files.length; files.push({ p }); idOf.set(p, id); }
    return id;
  };

  let created = 0;
  for (let i = 0; i < 175; i++) {
    t += Math.floor(3600 * (1 + rnd() * 28));
    // команда в основном работает днём; ночные коммиты — редкие подвиги
    const hr = Math.floor((t % 86400) / 3600);
    if (rnd() < 0.8 && (hr < 9 || hr > 20)) t += (((10 + Math.floor(rnd() * 8)) - hr + 24) % 24) * 3600;
    const a = rnd() < 0.62 ? Math.floor(rnd() * 2) : 2 + Math.floor(rnd() * 3);
    const f = [], d = [];
    const createBias = created < 6 ? 0.95 : (pool.length - created) / pool.length * 0.35;
    if (created < pool.length && rnd() < createBias) {
      const cnt = 1 + Math.floor(rnd() * 2);
      for (let k = 0; k < cnt && created < pool.length; k++) {
        const id = ensure(pool[created++]);
        const sz = 8 + Math.floor(rnd() * 40);
        sizes.set(id, sz);
        f.push([id, sz]);
      }
    } else {
      const pickFrom = (dir) => {
        const inDir = [...idOf.entries()].filter(([p]) => p.startsWith(dir + '/')).map(([, id]) => id);
        const aliveIds = inDir.filter((id) => sizes.get(id) > 0);
        return aliveIds.length ? aliveIds : [...sizes.keys()].filter((id) => sizes.get(id) > 0);
      };
      const touch = (id) => {
        let sz = Math.max(1, sizes.get(id) + Math.floor((rnd() - 0.32) * 70) + (rnd() < 0.05 ? 260 : 0));
        sizes.set(id, sz);
        if (!f.some((x) => x[0] === id)) f.push([id, sz]);
      };
      const src = pickFrom(dirs[Math.floor(rnd() * dirs.length)]);
      const cnt = Math.min(src.length, 1 + Math.floor(rnd() * 3));
      for (let k = 0; k < cnt; k++) touch(src[Math.floor(rnd() * src.length)]);
      // межрайонные правки (тесты + код, апи + база) — из них растут дорожки
      if (rnd() < 0.45) {
        const other = pickFrom(dirs[Math.floor(rnd() * dirs.length)]);
        if (other.length) touch(other[Math.floor(rnd() * other.length)]);
      }
    }
    if (i > 95 && rnd() < 0.03) {
      const candidates = [...sizes.entries()].filter(([, s]) => s > 0 && s < 60);
      if (candidates.length) {
        const [id] = candidates[Math.floor(rnd() * candidates.length)];
        sizes.set(id, 0);
        d.push(id);
      }
    }
    commits.push({
      h: (i + 1).toString(16).padStart(7, 'a'),
      t, a,
      m: i === 0 ? 'init проекта' : msgs[Math.floor(rnd() * msgs.length)],
      f, d,
    });
  }
  return { v: 1, repo: 'demo-app', ref: 'main', authors, files, commits };
}

// ────────────────────────────── события UI ──────────────────────────────
$('#drop').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = ''; // иначе повторный выбор того же файла не даст события change
  loadFile(f);
});
$('#btnDemo').addEventListener('click', () => {
  loadData(makeDemoData());
  toast('Демо-город строится. Перетащите свой gitcity.json в любой момент.', true);
});

let dragDepth = 0;
addEventListener('dragenter', (e) => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault();
  dragDepth++;
  $('#dropzone').classList.add('on');
  $('#drop').classList.add('hot');
});
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('dragleave', (e) => {
  e.preventDefault();
  if (--dragDepth <= 0) {
    dragDepth = 0;
    $('#dropzone').classList.remove('on');
    $('#drop').classList.remove('hot');
  }
});
addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#dropzone').classList.remove('on');
  $('#drop').classList.remove('hot');
  if (e.dataTransfer.files.length) loadFile(e.dataTransfer.files[0]);
});

elPlay.addEventListener('click', () => {
  if (!player) return;
  if (player.applied >= player.N && !player.playing) player.jumpTo(0);
  player.playing = !player.playing;
  uiPlayState();
});
$('#btnStart').addEventListener('click', () => player && player.jumpTo(0));
$('#btnEnd').addEventListener('click', () => player && player.jumpTo(player.N));
$('#btnPrev').addEventListener('click', () => player && player.step(-1));
$('#btnNext').addEventListener('click', () => player && player.step(1));
$('#btnEject').addEventListener('click', () => {
  if (player) { player.playing = false; uiPlayState(); }
  $('#start').classList.remove('off');
});

elTimeline.addEventListener('pointerdown', () => { timelineDrag = true; });
elTimeline.addEventListener('pointercancel', () => { timelineDrag = false; });
addEventListener('pointerup', () => { timelineDrag = false; });
elTimeline.addEventListener('input', () => {
  setFill(elTimeline);
  if (player) player.jumpTo(+elTimeline.value);
});
elSpeed.addEventListener('input', uiSpeed);

$('#tglRoads').addEventListener('click', (e) => {
  e.currentTarget.classList.toggle('on');
  if (city) city.setRoadsVisible(e.currentTarget.classList.contains('on'));
});
$('#tglNames').addEventListener('click', (e) => {
  e.currentTarget.classList.toggle('on');
  if (city) city.setNamesVisible(e.currentTarget.classList.contains('on'));
});
$('#tglLegend').addEventListener('click', (e) => {
  e.currentTarget.classList.toggle('on');
  $('#legend').classList.toggle('on', e.currentTarget.classList.contains('on'));
});

addEventListener('keydown', (e) => {
  if (!player || e.target.tagName === 'INPUT' || $('#start').classList.contains('off') === false) return;
  if (e.code === 'Space') { e.preventDefault(); elPlay.click(); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); player.step(1); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); player.step(-1); }
});

addEventListener('pointermove', onHover);
addEventListener('resize', () => {
  if (!renderer) return;
  renderer.setSize(innerWidth, innerHeight);
  if (city) city.controls.apply();
});

// ────────────────────────────── главный цикл ──────────────────────────────
let lastT = performance.now(), statsAt = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.06, (now - lastT) / 1000);
  lastT = now;
  if (!city || !renderer) return;
  player.tick(dt);
  city.update(dt);
  renderer.render(city.scene, city.camera);
  if (now - statsAt > 180) { statsAt = now; uiStats(); }
}
requestAnimationFrame(frame);

// ────────────────────────────── автозагрузка и selftest ──────────────────────────────
const params = new URLSearchParams(location.search);

addEventListener('error', (e) => {
  if (params.has('selftest')) document.title = 'SELFTEST:FAIL:' + (e.message || 'error');
});

// ?at=0..1 или at=end — открыть сразу на нужном моменте истории; ?zoom=0.7 — поджать камеру
function applyAtParam() {
  if (!player) return;
  if (params.has('at')) {
    player.playing = false;
    const v = params.get('at');
    const k = v === 'end' ? player.N : Math.round(clamp(parseFloat(v) || 0, 0, 1) * player.N);
    player.jumpTo(k);
    uiPlayState();
  }
  const zf = parseFloat(params.get('zoom'));
  if (zf > 0.05 && zf < 20) {
    city.controls.userTouched = true; // камера зафиксирована — слежение не перетянет зум
    city.controls.zoom = clamp(city.controls.zoom * zf, city.controls.minZoom, city.controls.maxZoom);
    city.controls.apply();
  }
}

if (params.get('src')) {
  fetch(params.get('src'))
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((data) => {
      loadData(data);
      applyAtParam();
      if (params.has('selftest')) selftestCheck();
    })
    .catch((e) => {
      if (params.has('selftest')) document.title = 'SELFTEST:FAIL:' + e.message;
      toast('Не удалось загрузить ' + params.get('src') + ': ' + e.message);
    });
} else if (params.has('selftest') || params.has('demo')) {
  try {
    loadData(makeDemoData());
    applyAtParam();
    if (params.has('selftest')) selftestCheck();
  } catch (e) {
    if (params.has('selftest')) document.title = 'SELFTEST:FAIL:' + e.message;
    else throw e;
  }
}

function selftestCheck() {
  player.playing = false;
  player.jumpTo(player.N);
  let frames = 0;
  (function chk() {
    if (++frames < 12) return requestAnimationFrame(chk);
    const tri = renderer ? renderer.info.render.triangles : 0;
    const stat = `tri=${tri},files=${player.stats.files},persons=${city ? city.persons.size : -1},nodes=${city ? city.graph.nodes.length : -1},cars=${city ? city.cars.cars.length : -1}`;
    const ok = tri > 500 && player.stats.files > 3 && city.persons.size > 0;
    document.title = (ok ? 'SELFTEST:OK:' : 'SELFTEST:FAIL:') + stat;
    city = null; // дальше рендерить незачем — экономим виртуальное время headless-прогона

  })();
}
})();
