'use strict';
// 화면. 서버가 준 설계 모델을 펼침 상태에 맞게 배치하고 캔버스에 그린다.
const $ = id => document.getElementById(id);
const token = location.hash.slice(1);
const api = async (p, opt = {}) => {
  const r = await fetch(p, { ...opt, headers: { 'X-Token': token, ...(opt.headers || {}) } });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
};
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmt = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? (n / 1e3).toFixed(0) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n);
const full = n => n.toLocaleString('en-US');
const SEP = '\n';                       // 경로 구분자 (인스턴스 이름에는 줄바꿈이 없다)
const shown = p => p.split(SEP).join('.');

let appName = '';
let D = null, topIdx = 0, mods = new Map();
let S;                                  // 펼침 상태
const resetState = () => { S = { open: new Set(), groups: new Set(), unstacked: new Set() }; cache.clear(); nodes.clear(); sel = null; hl = null; };
const O = { hideClk: true, stack: true, group: true, hideNc: false, logic: false, dark: false };
try { Object.assign(O, JSON.parse(localStorage.getItem('viewerOptions') || '{}')); } catch { /* 저장된 옵션 없음 */ }

const getMod = async id => {
  if (!mods.has(id)) mods.set(id, api('/api/module?id=' + id));
  return mods.get(id);
};

/* ---------- 포트 묶기 ---------- */
const sideOf = d => d === 'o' || d === 'b' ? 'E' : 'W';
const clkName = /(^|_)(clk|clock|rst|reset|rstn|resetn)(_|$|n$)/i;
const roleOf = p => p.r || (p.w === 1 && p.d === '?' && clkName.test(p.n) ? 'c' : '');

function splitByPrefix(idx, ports, want = 8, cap = 14) {
  let gs = [{ depth: 0, m: idx, stop: false }];
  while (gs.length < want) {
    const g = gs.filter(x => x.m.length > 1 && !x.stop).sort((a, b) => b.m.length - a.m.length)[0];
    if (!g) break;
    const sub = new Map();
    for (const i of g.m) {
      const t = ports[i].n.split('_').slice(0, g.depth + 1).join('_');
      if (!sub.has(t)) sub.set(t, []);
      sub.get(t).push(i);
    }
    if (sub.size === 1) {
      const longest = Math.max(...g.m.map(i => ports[i].n.split('_').length));
      if (++g.depth > longest) g.stop = true;
      continue;
    }
    let parts = [...sub.values()].map(m => ({ depth: g.depth + 1, m, stop: false }));
    const room = cap - gs.length + 1;
    if (parts.length > room) {
      // 갈래가 너무 많으면 큰 것만 남기고 나머지는 '기타'로 모은다.
      if (room < 4) { g.stop = true; continue; }
      const keep = new Set([...parts].sort((a, b) => b.m.length - a.m.length).slice(0, room - 1));
      parts = [...parts.filter(x => keep.has(x)), { depth: 0, m: parts.filter(x => !keep.has(x)).flatMap(x => x.m), stop: true, rest: true }];
    }
    gs.splice(gs.indexOf(g), 1, ...parts);
  }
  return gs.map(g => Object.assign(g.m, { rest: g.rest }));
}
const commonPrefix = a => { let p = a[0]; for (const s of a) while (!s.startsWith(p)) p = p.slice(0, -1); return p; };

// 블록에 보일 포트 목록. 묶음 하나가 포트 하나로 보인다.
function visiblePorts(path, md) {
  const out = [], P = md.ports;
  for (const dirs of [['i', '?'], ['f'], ['o'], ['b']]) {
    const idx = P.map((p, i) => i).filter(i => dirs.includes(P[i].d) && !(O.hideClk && roleOf(P[i])));
    if (!idx.length) continue;
    const groups = O.group && idx.length > 8 && dirs[0] !== 'f' ? splitByPrefix(idx, P) : idx.map(i => [i]);
    for (const m of groups) {
      const pre = commonPrefix(m.map(i => P[i].n)), key = dirs[0] + ':' + P[m[0]].n + ':' + m.length;
      const open = m.length > 1 && S.groups.has(path + SEP + SEP + key);
      if (m.length === 1 || open)
        m.forEach((i, k) => out.push({ key: 'p' + i, group: open ? key : null, first: k === 0, m: [i], label: P[i].n, w: P[i].w, d: P[i].d, side: sideOf(P[i].d), role: roleOf(P[i]) }));
      else
        out.push({ key, group: key, closed: true, m, label: m.rest ? '기타' : pre + '*', w: m.reduce((s, i) => s + P[i].w, 0), d: P[m[0]].d, side: sideOf(P[m[0]].d), role: '' });
    }
  }
  return out;
}
const portText = p => p.label + (p.closed ? ` (${p.m.length})` : p.w > 1 ? ` [${p.w - 1}:0]` : '');

/* ---------- 반복 인스턴스 묶기 ---------- */
function makeBlocks(path, md) {
  const rows = md.insts.map((inst, i) => ({ inst, i }));
  const single = r => ({ id: r.inst.n, name: r.inst.n, mod: r.inst.m, insts: [r.inst], path: path + SEP + r.inst.n });
  if (!O.stack) return rows.map(single);
  const by = (list, keyOf) => { const m = new Map(); for (const r of list) { const k = keyOf(r); m.has(k) ? m.get(k).push(r) : m.set(k, [r]); } return m; };
  let g = by(rows, r => r.inst.m + '|' + r.inst.n.replace(/\d+/g, '#'));
  if (g.size > 120) g = by(rows, r => r.inst.m + '|');
  const out = [];
  for (const [k, list] of g) {
    const id = '\t' + k;
    if (list.length < 3) out.push(...list.map(single));
    else if (S.unstacked.has(path + SEP + id)) out.push(...list.map(r => ({ ...single(r), stackId: path + SEP + id })));
    else {
      const names = list.map(r => r.inst.n);
      const pre = commonPrefix(names);
      out.push({ id, name: names.length > 1 && pre ? pre + '…' : D.modules[list[0].inst.m].n, mod: list[0].inst.m, insts: list.map(r => r.inst), stack: list.length, path: path + SEP + id });
    }
  }
  return out;
}

/* ---------- 배치 ---------- */
const HEAD = 34, FOOT = 18, PH = 17, elk = new ELK({ workerUrl: '/elk-worker.js' });
const mctx = document.createElement('canvas').getContext('2d');
const FONT = '"Segoe UI","Malgun Gothic","Noto Sans CJK KR","DejaVu Sans",sans-serif';
const textW = (t, px, bold) => { mctx.font = `${bold ? '600 ' : ''}${px}px ${FONT}`; return mctx.measureText(t).width; };
const cache = new Map();                // 경로 -> { sig, layout }
const nodes = new Map();                // 경로 -> { mod, inst, parent } (강조 추적과 검색용)

const under = (set, path) => [...set].filter(x => x === path || x.startsWith(path + SEP)).sort().join('\f');
const sigOf = path => [O.hideClk, O.stack, O.group, O.hideNc, O.logic].join() + '\v' + [S.open, S.groups, S.unstacked].map(s => under(s, path)).join('\v');

// 모듈 안 net을 블록 포트 사이의 선으로 바꾼다.
function makeEdges(md, blocks, blockPorts, ownPorts, used) {
  const ends = md.nets.map(() => []);
  const lookup = vis => { const m = new Map(); for (const p of vis) for (const i of p.m) m.set(i, p); return m; };
  const own = lookup(ownPorts);
  md.ports.forEach((p, i) => { const v = own.get(i); if (v && p.net != null) ends[p.net].push({ b: -1, p: v, drv: p.d === 'i', bi: p.d === 'b' || p.d === 'f' }); });
  blocks.forEach((b, bi) => {
    const look = lookup(blockPorts[bi].vis), P = blockPorts[bi].md.ports;
    for (const inst of b.insts) for (let k = 0; k < inst.c.length; k += 2) {
      const v = look.get(inst.c[k]); if (!v) continue;
      const d = P[inst.c[k]].d;
      ends[inst.c[k + 1]].push({ b: bi, p: v, drv: d === 'o', bi: d === 'b' || d === 'f' });
    }
  });
  const edges = new Map();
  ends.forEach((list, n) => {
    const [, w, logic, role] = md.nets[n];
    if (O.hideClk && role) return;
    // 모듈 안의 assign/always와만 이어진 포트도 연결된 것으로 본다.
    if (logic) for (const e of list) used.add(e.b + '/' + e.p.key);
    if (O.logic) {
      if (logic & 1) list.push({ b: -2, p: { key: 'out', side: 'E' }, drv: true });
      if (logic & 2) list.push({ b: -2, p: { key: 'in', side: 'W' }, drv: false });
    }
    if (list.length < 2) return;
    const uniq = new Map(); for (const e of list) uniq.set(e.b + '/' + e.p.key, e);
    const all = [...uniq.values()];
    let src = all.filter(e => e.drv);
    if (!src.length) src = all.filter(e => e.bi).slice(0, 1);
    if (!src.length) return;
    for (const s of src) for (const t of all) {
      if (s === t || t.drv) continue;
      let a = s, b = t;
      // 배치 엔진 제약: 왼쪽 경계 포트는 시작점, 오른쪽 경계 포트는 끝점이어야 한다.
      if ((a.b === -1 && a.p.side === 'E') || (b.b === -1 && b.p.side === 'W')) [a, b] = [b, a];
      if ((a.b === -1 && a.p.side === 'E') || (b.b === -1 && b.p.side === 'W')) continue;
      if (a.b === b.b && a.p === b.p) continue;
      const k = a.b + '/' + a.p.key + '>' + b.b + '/' + b.p.key;
      let e = edges.get(k);
      if (!e) edges.set(k, e = { a, b, nets: [], bits: 0, role });
      e.nets.push(n); e.bits += w; if (e.role !== role) e.role = '';
    }
  });
  return [...edges.values()];
}

function collapsedBox(b, vis) {
  const m = D.modules[b.mod], L = vis.filter(p => p.side === 'W'), R = vis.filter(p => p.side === 'E');
  const lw = Math.max(0, ...L.map(p => textW(portText(p), 10))), rw = Math.max(0, ...R.map(p => textW(portText(p), 10)));
  return { w: Math.ceil(Math.max(120, textW(m.n, 14, true) + 46, lw + rw + 44)), h: HEAD + Math.max(1, L.length, R.length) * PH + FOOT };
}

async function layout(path, modId) {
  const sig = sigOf(path), hit = cache.get(path);
  if (hit && hit.sig === sig) return hit.layout;
  const md = await getMod(modId), blocks = makeBlocks(path, md);
  const kids = await Promise.all(blocks.map(async b => {
    const cmd = await getMod(b.mod);
    const isOpen = !b.stack && S.open.has(b.path) && cmd.insts.length > 0;
    nodes.set(b.path, { mod: b.mod, inst: b.insts[0], parent: path, stack: b.stack || 0 });
    const inner = isOpen ? await layout(b.path, b.mod) : null;
    return { md: cmd, vis: inner ? inner.ports : visiblePorts(b.path, cmd), inner };
  }));
  let own = visiblePorts(path, md);
  const used = new Set(), edges = makeEdges(md, blocks, kids, own, used), wired = new Set();
  for (const e of edges) for (const q of [e.a, e.b]) { used.add(q.b + '/' + q.p.key); wired.add(q.b + '/' + q.p.key); }
  if (O.hideNc) {
    own = own.filter(p => used.has('-1/' + p.key));
    kids.forEach((k, i) => { if (!k.inner) k.vis = k.vis.filter(p => used.has(i + '/' + p.key)); });
  }
  const deg = new Set(); for (const e of edges) { deg.add(e.a.b); deg.add(e.b.b); }

  const ch = [], loose = [], pid = (b, p) => b + '/' + p.key;
  const boxes = blocks.map((b, i) => {
    const k = kids[i], size = k.inner ? { w: k.inner.w, h: k.inner.h } : collapsedBox(b, k.vis);
    const box = { b, i, ...size, inner: k.inner, ports: k.vis.map(p => ({ ...p, nc: !used.has(pid(i, p)) })) };
    if (!deg.has(i)) loose.push(box);
    else ch.push({
      id: 'b' + i, width: size.w, height: size.h,
      layoutOptions: { 'elk.portConstraints': k.inner ? 'FIXED_POS' : 'FIXED_SIDE' },
      ports: box.ports.map(p => ({ id: pid(i, p), width: 1, height: 1, ...(k.inner ? { x: p.side === 'W' ? 0 : size.w - 1, y: p.y } : {}), layoutOptions: { 'elk.port.side': p.side === 'W' ? 'WEST' : 'EAST' } })),
    });
    return box;
  });
  if (deg.has(-2)) ch.push({ id: 'logic', width: 110, height: 46, layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE' }, ports: [{ id: '-2/in', width: 1, height: 1, layoutOptions: { 'elk.port.side': 'WEST' } }, { id: '-2/out', width: 1, height: 1, layoutOptions: { 'elk.port.side': 'EAST' } }] });
  const bound = own.filter(p => wired.has('-1/' + p.key)), nc = own.filter(p => !wired.has('-1/' + p.key));
  for (const p of bound) ch.push({
    id: 'x' + p.key, width: Math.ceil(textW(portText(p), 10)) + 12, height: 14,
    layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE', 'elk.layered.layering.layerConstraint': p.side === 'W' ? 'FIRST' : 'LAST' },
    ports: [{ id: '-1/' + p.key, width: 1, height: 1, layoutOptions: { 'elk.port.side': p.side === 'W' ? 'EAST' : 'WEST' } }],
  });
  const run = () => elk.layout({
    id: 'root', children: ch,
    edges: edges.map((e, i) => ({ id: 'e' + i, sources: [pid(e.a.b, e.a.p)], targets: [pid(e.b.b, e.b.p)] })),
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL', 'elk.separateConnectedComponents': 'false',
      'elk.spacing.nodeNode': '34', 'elk.layered.spacing.nodeNodeBetweenLayers': '46', 'elk.spacing.edgeEdge': '9', 'elk.layered.spacing.edgeEdgeBetweenLayers': '9',
      'elk.spacing.edgeNode': '16', 'elk.layered.spacing.edgeNodeBetweenLayers': '16', 'elk.layered.thoroughness': edges.length > 400 ? '2' : '7', 'elk.padding': '[top=0,left=0,bottom=0,right=0]',
    },
  });
  // 1차 배치에서 선이 덜 꼬이는 포트 순서를 얻고, 2차에서 머리글 아래 일정 간격으로 고정한다.
  let g = { width: 0, height: 0, children: [], edges: [] };
  if (ch.length) {
    g = await run();
    const first = new Map(g.children.map(n => [n.id, n]));
    let again = false;
    for (const box of boxes) {
      const c = !box.inner && ch.find(n => n.id === 'b' + box.i); if (!c) continue;
      const py = new Map(first.get(c.id).ports.map(p => [p.id, p.y]));
      for (const side of ['W', 'E'])
        box.ports.map((p, j) => [p, c.ports[j]]).filter(([p]) => p.side === side).sort((a, b) => py.get(a[1].id) - py.get(b[1].id))
          .forEach(([, q], n) => { q.x = side === 'W' ? 0 : box.w - 1; q.y = HEAD + n * PH + 8; });
      c.layoutOptions = { 'elk.portConstraints': 'FIXED_POS' }; again = true;
    }
    if (again) g = await run();
  }

  const padX = 26, padY = HEAD + 16;
  let W = g.width + padX * 2, H = g.height + padY;
  const at = new Map(g.children.map(n => [n.id, n]));
  for (const box of boxes) {
    const n = at.get('b' + box.i); if (!n) continue;
    box.x = n.x + padX; box.y = n.y + padY;
    const py = new Map(n.ports.map(p => [p.id, p]));
    for (const p of box.ports) if (!box.inner) p.y = py.get(pid(box.i, p)).y;
  }
  // 연결이 없는 블록은 아래에 격자로 놓는다.
  if (loose.length) {
    const area = loose.reduce((s, b) => s + (b.w + 30) * (b.h + 30), 0);
    const maxW = Math.max(g.width, Math.sqrt(area) * 1.5, ...loose.map(b => b.w));
    let x = 0, y = H + (g.height ? 34 : 0), rowH = 0;
    for (const b of loose.sort((a, c) => c.h - a.h)) {
      if (x && x + b.w > maxW) { x = 0; y += rowH + 30; rowH = 0; }
      b.x = x + padX; b.y = y; x += b.w + 30; rowH = Math.max(rowH, b.h);
      W = Math.max(W, x - 30 + padX * 2);
      if (!b.inner) { let l = 0, r = 0; for (const p of b.ports) p.y = HEAD + (p.side === 'W' ? l++ : r++) * PH + 8; }
    }
    H = y + rowH;
  }
  W = Math.max(W, textW(D.modules[modId].n, 15, true) + 130);
  const ports = [], gx = W - padX * 2 - g.width;   // 폭이 늘어난 만큼 오른쪽 경계 포트의 선을 늘린다
  for (const p of bound) { const n = at.get('x' + p.key); ports.push({ ...p, y: n.y + padY + 7, lx: n.x + padX, lw: n.width }); }
  const ys = { W: H + 14, E: H + 14 };
  for (const p of nc) { ports.push({ ...p, y: ys[p.side], nc: !used.has('-1/' + p.key), lx: null }); ys[p.side] += PH; }
  if (nc.length) H = Math.max(ys.W, ys.E);
  H += 22;
  const lines = g.edges.map((ge, i) => {
    const pts = []; for (const s of ge.sections) pts.push(s.startPoint, ...(s.bendPoints || []), s.endPoint);
    const xy = pts.map(q => [q.x + padX, q.y + padY]);
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const [x, y] of xy) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return { ...edges[i], pts: xy, bb: [x0, y0, x1, y1] };
  });
  const lg = at.get('logic');
  const res = { path, mod: modId, md, w: W, h: H, boxes, lines, ports, gx, logic: lg ? { x: lg.x + padX, y: lg.y + padY, w: 110, h: 46 } : null };
  // 상위 배치에서 쓰는 포트 묶음에는 m(원래 포트 번호)과 y가 있어야 한다.
  cache.set(path, { sig, layout: res });
  return res;
}

/* ---------- 화면 상태 ---------- */
const cv = $('cv'), ctx = cv.getContext('2d');
let V = { x: 0, y: 0, k: 1 }, root = null, sel = null, hl = null, hits = [], dirty = false, hover = null;
const draw = () => { if (!dirty) { dirty = true; requestAnimationFrame(() => { dirty = false; paint(); }); } };
const smooth = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
const lerp = (a, b, t) => a + (b - a) * t;
const LIGHT = { bg: '#f6f7f9', grid: '#e3e6ec', box: '#ffffff', boxS: '#8b97aa', black: '#eceef2', text: '#1c2330', dim: '#667085', wire: '#64748b', bus: '#33506f', clk: '#c2700a', rst: '#b3405f', acc: '#2563eb', ff: '#0f766e', cont: ['#eef3fa', '#f7f9fc'] };
const DARK = { bg: '#12151b', grid: '#20252f', box: '#232936', boxS: '#66738a', black: '#191d25', text: '#e4e8ef', dim: '#98a2b3', wire: '#75849b', bus: '#a3bbd9', clk: '#e7a14a', rst: '#ee8aa5', acc: '#6ea0ff', ff: '#5cc8bb', cont: ['#1a1f29', '#161a22'] };
let C = LIGHT;

function fitText(t, maxW, px, min, bold) {
  let w = textW(t, px, bold);
  if (w > maxW) { px = Math.max(min, px * maxW / w); w = textW(t, px, bold); }
  if (w > maxW) {
    let n = Math.floor(t.length * maxW / w) - 1;
    if (n < 2) return null;
    t = t.slice(0, n) + '…';
  }
  return { t, px };
}
function label(t, x, y, px, color, align = 'left', bold = false, alpha = 1) {
  if (alpha <= 0.02) return;
  ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.font = `${bold ? '600 ' : ''}${px}px ${FONT}`; ctx.fillText(t, x, y); ctx.globalAlpha = 1;
}

let VW = 0, VH = 0;
function paint() {
  const dpr = devicePixelRatio || 1, r = cv.getBoundingClientRect();
  VW = r.width; VH = r.height;
  if (cv.width !== Math.round(VW * dpr) || cv.height !== Math.round(VH * dpr)) { cv.width = Math.round(VW * dpr); cv.height = Math.round(VH * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, VW, VH);
  let step = 40 * V.k; while (step < 22) step *= 4; while (step > 100) step /= 4;
  ctx.fillStyle = C.grid;
  for (let x = V.x % step; x < VW; x += step) for (let y = V.y % step; y < VH; y += step) ctx.fillRect(x, y, 1.5, 1.5);
  hits = [];
  if (root) container(root, V.x, V.y, 0, { path: root.path, name: root.path, mod: root.mod });
}
const seen = (x, y, w, h) => x < VW && y < VH && x + w > 0 && y + h > 0;

function toggleButton(x, y, s, plus, act) {
  ctx.fillStyle = C.acc; ctx.beginPath(); ctx.arc(x, y, s / 2, 0, 7); ctx.fill();
  ctx.strokeStyle = C.bg; ctx.lineWidth = Math.max(1.3, s / 9); ctx.beginPath();
  ctx.moveTo(x - s * .24, y); ctx.lineTo(x + s * .24, y);
  if (plus) { ctx.moveTo(x, y - s * .24); ctx.lineTo(x, y + s * .24); }
  ctx.stroke();
  hits.push({ x: x - s / 2 - 2, y: y - s / 2 - 2, w: s + 4, h: s + 4, act, cursor: 'pointer' });
}

function portMark(p, x, y, west, a) {
  // 포트 핀과 이름. 확대할수록 서서히 나타난다.
  if (a <= 0.02) return;
  const k = V.k, col = p.role === 'c' ? C.clk : p.role === 'r' ? C.rst : p.nc ? C.dim : C.text;
  ctx.globalAlpha = a; ctx.fillStyle = p.closed ? C.acc : col;
  const s = (p.closed ? 6 : 4) * k; ctx.fillRect(x - s / 2, y - s / 2, s, s); ctx.globalAlpha = 1;
}
function groupHit(p, path, x, y, w) {
  if (!p.group || V.k < .55) return;
  hits.push({ x, y: y - 8 * V.k, w, h: 16 * V.k, cursor: 'pointer', tip: p.closed ? '누르면 포트 묶음을 펼칩니다' : '누르면 포트 묶음을 접습니다', act: () => toggle(S.groups, path + SEP + SEP + p.group, path) });
}

function container(L, x, y, depth, info) {
  const k = V.k, w = L.w * k, h = L.h * k;
  if (!seen(x, y, w, h)) return;
  if (w < 150 && depth) return solid({ b: info, w: L.w, h: L.h, ports: [], inner: L }, x, y);
  const m = D.modules[L.mod], on = sel && sel.path === L.path;
  ctx.fillStyle = C.cont[depth % 2]; ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = on ? C.acc : C.boxS; ctx.lineWidth = on ? 2.5 : 1.2; ctx.strokeRect(x, y, w, h);
  hits.push({ x, y, w, h, node: { path: L.path, mod: L.mod }, bg: true });

  const pa = smooth(4.5, 8.5, 10 * k), net = hl && hl.get(L.path);
  const strong = [];
  const wire = (e, lit) => {
    const col = lit ? C.acc : e.role === 'c' ? C.clk : e.role === 'r' ? C.rst : e.bits > 1 ? C.bus : C.wire;
    ctx.strokeStyle = col; ctx.globalAlpha = lit ? 1 : hl ? .22 : lerp(.5, .95, smooth(.15, .6, k));
    ctx.lineWidth = (e.bits > 1 ? Math.max(1.1, Math.min(4, 2.6 * k)) : Math.max(.6, Math.min(2, 1.1 * k))) + (lit ? 1.2 : 0);
    ctx.beginPath(); e.pts.forEach(([a, b], i) => i ? ctx.lineTo(x + a * k, y + b * k) : ctx.moveTo(x + a * k, y + b * k)); ctx.stroke(); ctx.globalAlpha = 1;
  };
  for (const e of L.lines) {
    const [a, b, c, d] = e.bb;
    if (!seen(x + a * k - 3, y + b * k - 3, (c - a) * k + 6, (d - b) * k + 6)) continue;
    if (net && e.nets.some(n => net.has(n))) strong.push(e); else wire(e, false);
    hits.push({ edge: e, x: x + a * k - 5, y: y + b * k - 5, w: (c - a) * k + 10, h: (d - b) * k + 10, ox: x, oy: y, L });
  }
  strong.forEach(e => wire(e, true));
  // 경계 포트: 테두리에서 안쪽 이름표까지 잇는다.
  for (const p of L.ports) {
    const west = p.side === 'W', bx = west ? x : x + w, py = y + p.y * k;
    if (py < -20 || py > VH + 20) continue;
    if (p.lx != null) {
      const ex = x + (west ? p.lx + p.lw : p.lx) * k;
      const lit = net && p.m.some(i => net.has(L.md.ports[i].net));
      ctx.strokeStyle = lit ? C.acc : p.role === 'c' ? C.clk : p.role === 'r' ? C.rst : p.w > 1 ? C.bus : C.wire;
      ctx.globalAlpha = lit ? 1 : hl ? .22 : lerp(.5, .95, smooth(.15, .6, k)) * (1 - pa * .75); ctx.lineWidth = Math.max(.6, (p.w > 1 ? 2.6 : 1.1) * Math.min(1.5, k)) + (lit ? 1.2 : 0);
      ctx.beginPath(); ctx.moveTo(bx, py); ctx.lineTo(ex, py); ctx.stroke(); ctx.globalAlpha = 1;
    }
    portMark(p, bx, py, west, pa);
    const tx = west ? x + (p.lx != null ? p.lx + 6 : 8) * k : p.lx != null ? x + (p.lx + p.lw - 6) * k : bx - 8 * k, tw = textW(portText(p), 10) * k;
    if (pa > .02) { ctx.globalAlpha = pa; ctx.fillStyle = C.cont[depth % 2]; ctx.fillRect(west ? tx - 2 : tx - tw - 2, py - 6 * k, tw + 4, 12 * k); ctx.globalAlpha = 1; }
    label(portText(p), tx, py, 10 * k, p.closed ? C.acc : p.nc ? C.dim : C.text, west ? 'left' : 'right', false, pa);
    groupHit(p, L.path, west ? tx : tx - tw, py, tw);
  }
  if (L.logic) {
    const g = L.logic; ctx.fillStyle = C.black; ctx.strokeStyle = C.boxS; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    ctx.fillRect(x + g.x * k, y + g.y * k, g.w * k, g.h * k); ctx.strokeRect(x + g.x * k, y + g.y * k, g.w * k, g.h * k); ctx.setLineDash([]);
    label('내부 로직', x + (g.x + g.w / 2) * k, y + (g.y + g.h / 2) * k, 12 * k, C.dim, 'center', false, smooth(5, 8, 12 * k));
  }
  for (const b of L.boxes) {
    const bx = x + b.x * k, by = y + b.y * k;
    if (b.inner) container(b.inner, bx, by, depth + 1, b.b); else solid(b, bx, by);
  }
  // 버스 폭 라벨
  const la = smooth(6.5, 10, 9 * k);
  const put = [];
  if (la > .02) for (const e of L.lines) {
    if (e.bits < 2 && e.nets.length < 2) continue;
    let best = null, len = 40;
    for (let i = 1; i < e.pts.length; i++) { const [a, b] = e.pts[i - 1], [c, d] = e.pts[i]; if (b === d && Math.abs(c - a) > len) { len = Math.abs(c - a); best = [(a + c) / 2, b]; } }
    if (!best) continue;
    const t = e.nets.length > 1 ? `${e.nets.length}개 · ${full(e.bits)}b` : `${e.bits}b`, px = x + best[0] * k, py = y + best[1] * k;
    if (textW(t, 9) + 6 > len || !seen(px - 60, py - 10, 120, 20)) continue;
    if (put.some(([a, b]) => Math.abs(a - px) < 70 * k && Math.abs(b - py) < 11 * k)) continue;
    put.push([px, py]);
    const tw = textW(t, 9) * k; ctx.globalAlpha = la; ctx.fillStyle = C.cont[depth % 2]; ctx.fillRect(px - tw / 2 - 3, py - 6 * k, tw + 6, 12 * k); ctx.globalAlpha = 1;
    label(t, px, py, 9 * k, C.dim, 'center', false, la);
  }
  // 제목: 화면에서 너무 작아지지 않게 하고, 위쪽이 화면 밖이면 따라 내려온다.
  const tp = fitText(m.n + (depth ? '   ' + info.name : ''), Math.min(w, VW) - 46, Math.min(24, Math.max(11, 15 * k)), 9, true);
  if (tp) {
    const hh = Math.max(HEAD * k, tp.px + 8), ty = Math.min(Math.max(y, depth * 27), y + h - hh), tx = Math.max(x, 0);
    const tw = textW(tp.t, tp.px, true);
    ctx.globalAlpha = .93; ctx.fillStyle = C.cont[depth % 2]; ctx.fillRect(tx + 1, ty + 1, Math.min(w - 2, tw + 48), hh - 2); ctx.globalAlpha = 1;
    label(tp.t, tx + 12, ty + hh / 2, tp.px, C.text, 'left', true);
    if (depth) toggleButton(tx + tw + 28, ty + hh / 2, Math.max(13, Math.min(20, 16 * k)), false, () => toggle(S.open, L.path, L.path));
  }
}

function solid(o, x, y) {
  const k = V.k, w = o.w * k, h = o.h * k, b = o.b;
  if (!seen(x - 8, y - 8, w + 16, h + 16)) return;
  const m = D.modules[b.mod], on = sel && sel.path === b.path, black = m.k === 'b';
  const frame = (dx, dy) => { ctx.fillRect(x + dx, y + dy, w, h); ctx.strokeRect(x + dx, y + dy, w, h); };
  ctx.fillStyle = black ? C.black : C.box; ctx.strokeStyle = on ? C.acc : C.boxS; ctx.lineWidth = on ? 2.5 : Math.max(.7, Math.min(1.5, 1.2 * k));
  if (black) ctx.setLineDash([5, 3]);
  if (b.stack) { const d = Math.min(5, 5 * k + 1); frame(d * 2, d * 2); frame(d, d); }
  frame(0, 0); ctx.setLineDash([]);
  hits.push({ x, y, w, h, node: b });
  const pa = o.ports.length ? smooth(4.5, 8.5, 10 * k) : 0, ma = smooth(3.2, 5.5, 10 * k) * (o.inner ? 0 : 1);
  for (const p of o.ports) {
    const west = p.side === 'W', px = west ? x : x + w, py = y + p.y * k;
    portMark(p, px, py, west, pa);
    label(portText(p), west ? px + 8 * k : px - 8 * k, py, 10 * k, p.closed ? C.acc : p.nc ? C.dim : C.text, west ? 'left' : 'right', false, pa);
    groupHit(p, b.path, west ? px : px - w / 2, py, w / 2);
  }
  const btn = (D.modules[b.mod].kids.length > 0 || b.stack) && w > 34 && h > 20, bs = Math.max(13, Math.min(22, 15 * k));
  // 모듈명: 멀리서는 블록 가운데, 가까이서는 머리글 자리
  const tp = w > 24 && fitText(m.n, w - 8 - (btn && ma > .5 ? bs + 6 : 0), Math.min(26, Math.max(11, 14 * k)), 7, true);
  if (tp && h > tp.px) label(tp.t, lerp(x + (w - textW(tp.t, tp.px, true)) / 2, x + 8 * k, ma), lerp(y + h / 2, y + 12 * k, ma), tp.px, C.text, 'left', true);
  if (ma > .02) {
    const sub = fitText((b.stack ? `×${b.stack}  ` : '') + b.name, w - 16 * k, 10 * k, 10 * k);
    if (sub) label(sub.t, x + 8 * k, y + 26 * k, sub.px, C.dim, 'left', false, ma);
    if (m.tff) label(`FF ${fmt(m.tff)}b`, x + 8 * k, y + h - 9 * k, 9 * k, C.ff, 'left', true, ma);
    if (m.ti) label(`하위 ${fmt(m.ti)}`, x + w - 8 * k, y + h - 9 * k, 9 * k, C.dim, 'right', false, ma);
    if (black) label('정의 없음', x + w - 8 * k, y + h - 9 * k, 9 * k, C.dim, 'right', false, ma);
  }
  if (btn) toggleButton(x + w - bs / 2 - 4, y + bs / 2 + 4, bs, !o.inner, () => b.stack ? toggle(S.unstacked, b.path, b.path.slice(0, b.path.lastIndexOf(SEP))) : toggle(S.open, b.path, b.path));
}

/* ---------- 조작 ---------- */
let busyN = 0;
const busy = async (msg, f) => {
  busyN++; const t = setTimeout(() => { $('busy').textContent = msg; $('busy').hidden = false; }, 150);
  try { return await f(); } catch (e) { console.error(e); $('busy').textContent = '오류: ' + e.message; $('busy').hidden = false; setTimeout(() => $('busy').hidden = true, 6000); }
  finally { clearTimeout(t); if (--busyN === 0 && !$('busy').textContent.startsWith('오류')) $('busy').hidden = true; }
};
let seq = 0;
async function relayout() {
  const my = ++seq, L = await layout(D.tops[topIdx].n, D.tops[topIdx].m);
  if (my === seq) { root = L; if (hl) hl = trace(hl.from.path, hl.from.nets); draw(); }
  return my === seq;
}
// 경로의 절대 좌표
function locate(path) {
  let L = root, x = 0, y = 0;
  if (!L) return null;
  if (path === L.path) return { x, y, w: L.w, h: L.h };
  for (;;) {
    const b = L.boxes.find(b => path === b.b.path || path.startsWith(b.b.path + SEP));
    if (!b) return null;
    x += b.x; y += b.y;
    if (b.b.path === path) return { x, y, w: b.w, h: b.h };
    if (!b.inner) return null;
    L = b.inner;
  }
}
const toggle = (set, key, anchor) => busy('배치 중…', async () => {
  const a = locate(anchor), had = set.has(key);
  had ? set.delete(key) : set.add(key);
  if (!await relayout()) return;
  const b = locate(anchor);
  if (a && b) { V.x += (a.x - b.x) * V.k; V.y += (a.y - b.y) * V.k; }   // 누른 블록이 제자리에 있게
  if (b && set === S.open && !had && (b.w * V.k > VW * .98 || b.h * V.k > VH * .98)) zoomTo(b);
  draw(); syncTree();
});
let anim = 0;
function zoomTo(r, max = 1.6) {
  if (!r) return;
  if (!VW) paint();
  const k = Math.min(max, VW / (r.w + 60), VH / (r.h + 60)), to = { k, x: VW / 2 - (r.x + r.w / 2) * k, y: VH / 2 - (r.y + r.h / 2) * k }, from = { ...V }, t0 = performance.now(), id = ++anim;
  const f = t => { if (id !== anim) return; const s = smooth(0, 1, (t - t0) / 260); V = { k: lerp(from.k, to.k, s), x: lerp(from.x, to.x, s), y: lerp(from.y, to.y, s) }; paint(); if (s < 1) requestAnimationFrame(f); };
  requestAnimationFrame(f);
}
const fit = () => root && zoomTo({ x: 0, y: 0, w: root.w, h: root.h });

// 선택한 net이 펼쳐진 계층을 넘어 이어지는 곳까지 찾는다.
function trace(path, nets) {
  const out = new Map(), q = nets.map(n => [path, n]);
  while (q.length) {
    const [p, n] = q.pop();
    if (n == null) continue;
    if (!out.has(p)) out.set(p, new Set());
    if (out.get(p).has(n)) continue;
    out.get(p).add(n);
    const L = cache.get(p)?.layout; if (!L) continue;
    for (const b of L.boxes) if (b.inner) { const c = b.b.insts[0].c; for (let i = 0; i < c.length; i += 2) if (c[i + 1] === n) q.push([b.b.path, b.inner.md.ports[c[i]].net]); }
    const me = nodes.get(p);
    if (me && p !== root.path) { const c = me.inst.c; for (let i = 0; i < c.length; i += 2) if (L.md.ports[c[i]].net === n) q.push([me.parent, c[i + 1]]); }
  }
  out.from = { path, nets };
  return out;
}

function hitAt(x, y) {
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    if (x < h.x || y < h.y || x > h.x + h.w || y > h.y + h.h) continue;
    if (!h.edge) return h;
    const p = h.edge.pts;
    for (let j = 1; j < p.length; j++) {
      const ax = h.ox + p[j - 1][0] * V.k, ay = h.oy + p[j - 1][1] * V.k, bx = h.ox + p[j][0] * V.k, by = h.oy + p[j][1] * V.k;
      if (x > Math.min(ax, bx) - 5 && x < Math.max(ax, bx) + 5 && y > Math.min(ay, by) - 5 && y < Math.max(ay, by) + 5) return h;
    }
  }
  return null;
}
let drag = null;
cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); drag = { x: e.offsetX, y: e.offsetY, vx: V.x, vy: V.y, moved: false }; anim++; });
cv.addEventListener('pointermove', e => {
  if (drag) {
    const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) { V.x = drag.vx + dx; V.y = drag.vy + dy; cv.style.cursor = 'grabbing'; $('tip').hidden = true; draw(); }
    return;
  }
  const h = hitAt(e.offsetX, e.offsetY), tip = $('tip');
  cv.style.cursor = h && (h.act || h.edge || (h.node && !h.bg)) ? 'pointer' : 'grab';
  let t = '';
  if (h?.edge) t = h.edge.nets.slice(0, 8).map(n => { const q = h.L.md.nets[n]; return q[0] + (q[1] > 1 ? ` [${q[1]}b]` : ''); }).join('\n') + (h.edge.nets.length > 8 ? `\n외 ${h.edge.nets.length - 8}개` : '');
  else if (h?.tip) t = h.tip;
  else if (h?.node && !h.bg) t = D.modules[h.node.mod].n + '\n' + h.node.name;
  tip.hidden = !t; tip.textContent = t; tip.style.left = Math.min(e.offsetX + 14, VW - 220) + 'px'; tip.style.top = e.offsetY + 16 + 'px';
});
cv.addEventListener('pointerup', e => {
  const d = drag; drag = null; cv.style.cursor = 'grab';
  if (!d || d.moved) return;
  const h = hitAt(e.offsetX, e.offsetY);
  if (h?.act) return h.act();
  if (h?.edge) { hl = trace(h.L.path, h.edge.nets); sel = null; showEdge(h.L, h.edge); }
  else if (h?.node) { select(h.node); if (h.bg) hl = null; }
  else { sel = hl = null; $('side').hidden = true; }
  draw(); syncTree();
});
cv.addEventListener('pointercancel', () => { drag = null; });
cv.addEventListener('pointerleave', () => { $('tip').hidden = true; });
cv.addEventListener('dblclick', e => { const h = hitAt(e.offsetX, e.offsetY); if (h?.node) zoomTo(locate(h.node.path)); });
cv.addEventListener('wheel', e => {
  e.preventDefault(); anim++;
  const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? .01 : .0016)), k = Math.min(6, Math.max(.004, V.k * f));
  V.x = e.offsetX - (e.offsetX - V.x) * k / V.k; V.y = e.offsetY - (e.offsetY - V.y) * k / V.k; V.k = k; draw();
}, { passive: false });
new ResizeObserver(draw).observe($('stage'));

/* ---------- 오른쪽 정보 ---------- */
const table = (heads, rows) => {
  const t = el('table'), h = t.createTHead().insertRow();
  heads.forEach(x => h.append(el('th', x[0] === '>' ? 'r' : '', x.replace('>', ''))));
  const b = t.createTBody();
  for (const r of rows) { const tr = b.insertRow(); r.forEach((c, i) => tr.append(el('td', heads[i][0] === '>' ? 'r' : '', c))); }
  return t;
};
async function select(n) {
  sel = n; draw();
  const m = D.modules[n.mod], md = await getMod(n.mod), s = $('side');
  if (sel !== n) return;
  s.replaceChildren(el('h3', '', m.n), el('div', 'dim', n.stack ? `같은 구조의 인스턴스 ${n.stack}개` : shown(n.path)));
  s.append(el('div', 'dim', m.k === 'b' ? '정의를 찾지 못한 모듈입니다. 포트 방향은 연결로 추정했습니다.' : `${m.file}:${m.line}`));
  const btns = el('div', 'row'); btns.style.marginTop = '8px';
  const add = (t, f) => { const b = el('button', '', t); b.onclick = f; btns.append(b); };
  add('확대', () => zoomTo(locate(n.path)));
  if (n.stackId) add('다시 묶기', () => toggle(S.unstacked, n.stackId, n.path.slice(0, n.path.lastIndexOf(SEP))));
  s.append(btns);
  if (m.k !== 'b') {
    s.append(el('h4', '', '레지스터'), table(['', '>이 모듈', '>하위 포함'], [['FF 비트', full(m.ff), full(m.tff)], ['메모리 배열 비트', full(m.mem), full(m.tmem)], ['래치 비트', full(m.lat), full(m.tlat)]]));
    if (md.regs.length) {
      const d = el('details'); d.append(el('summary', '', `레지스터 목록 ${md.regs.length}개`), table(['이름', '>비트', '클럭', '리셋'], md.regs.slice(0, 500).map(r => [r[0] + (r[2] === 'm' ? ' (메모리)' : r[2] === 'l' ? ' (래치)' : ''), full(r[1]), r[3] ? `${r[4]} ${r[3]}` : '', { async: '비동기 ', sync: '동기 ' }[r[5]] ? { async: '비동기 ', sync: '동기 ' }[r[5]] + r[6] : '없음'])));
      s.append(d);
    }
  }
  if (m.p.length) s.append(el('h4', '', '파라미터'), table(['이름', '값'], m.p));
  const dn = { i: '입력', o: '출력', b: '양방향', f: 'interface', '?': '모름' };
  s.append(el('h4', '', `포트 ${md.ports.length}개`), table(['이름', '방향', '>폭'], md.ports.slice(0, 1000).map(p => [p.n + (p.t ? ` (${p.t})` : ''), dn[p.d], p.d === 'f' ? '' : p.w])));
  s.hidden = false;
}
function showEdge(L, e) {
  const s = $('side');
  s.replaceChildren(el('h3', '', `연결 ${e.nets.length}개, ${full(e.bits)}비트`), el('div', 'dim', shown(L.path)));
  const name = q => q.b === -1 ? D.modules[L.mod].n + ' 경계' : q.b === -2 ? '내부 로직' : L.boxes[q.b].b.name;
  s.append(el('div', '', `${name(e.a)} → ${name(e.b)}`), el('h4', '', '신호'), table(['이름', '>폭'], e.nets.map(n => [L.md.nets[n][0], L.md.nets[n][1]])));
  s.hidden = false;
}

/* ---------- 계층 트리 ---------- */
const treeOpen = new Set();
function syncTree() {
  const t = $('tree'); t.replaceChildren();
  if (!D) return;
  const row = (name, mod, path, depth) => {
    const m = D.modules[mod], r = el('div', 'n' + (sel?.path === path ? ' sel' : ''));
    r.style.paddingLeft = depth * 14 + 4 + 'px';
    const a = el('span', 'a', m.kids.length ? (treeOpen.has(path) ? '▾' : '▸') : '');
    a.onclick = e => { e.stopPropagation(); treeOpen.has(path) ? treeOpen.delete(path) : treeOpen.add(path); syncTree(); };
    r.append(a, el('span', '', name), el('span', 'dim', depth ? m.n : ''));
    r.title = `${name} : ${m.n}`; r.onclick = () => go(path); t.append(r);
    if (treeOpen.has(path)) {
      m.kids.slice(0, 400).forEach(([n, id]) => row(n, id, path + SEP + n, depth + 1));
      if (m.kids.length > 400) { const x = el('div', 'dim', `외 ${full(m.kids.length - 400)}개 (검색으로 찾기)`); x.style.paddingLeft = depth * 14 + 34 + 'px'; t.append(x); }
    }
  };
  const top = D.tops[topIdx]; row(top.n, top.m, top.n, 0);
}
// 경로까지 펼치고 이동
const go = path => busy('배치 중…', async () => {
  const parts = path.split(SEP); let p = parts[0], mod = D.tops[topIdx].m, inst = null;
  for (let i = 1; i < parts.length; i++) {
    if (i > 1) S.open.add(p);
    const md = await getMod(mod); inst = md.insts.find(q => q.n === parts[i]);
    if (!inst) return;
    // 묶음 안에 있으면 풀어 준다
    const st = makeBlocks(p, md).find(b => b.stack && b.insts.includes(inst));
    if (st) S.unstacked.add(st.path);
    treeOpen.add(p); p += SEP + parts[i]; mod = inst.m;
  }
  await relayout();
  const L = cache.get(parts.slice(0, -1).join(SEP))?.layout, b = L?.boxes.find(x => x.b.path === path);
  hl = null; await select(b ? b.b : { path, mod, name: parts.at(-1) });
  zoomTo(locate(path)); syncTree();
});

/* ---------- 검색 ---------- */
let found = [], fi = 0;
function search(q) {
  found = []; fi = 0; q = q.trim().toLowerCase();
  if (q && D) {
    const top = D.tops[topIdx], has = new Map();
    // 하위에 일치하는 것이 있는 모듈만 내려간다.
    const any = id => { if (has.has(id)) return has.get(id); has.set(id, false); const r = D.modules[id].kids.some(([n, k]) => n.toLowerCase().includes(q) || D.modules[k].n.toLowerCase().includes(q) || any(k)); has.set(id, r); return r; };
    let level = [[top.n, top.m]];
    while (level.length && found.length < 100) {
      const next = [];
      for (const [p, id] of level) {
        if (!any(id)) continue;
        for (const [n, k] of D.modules[id].kids) {
          if (n.toLowerCase().includes(q) || D.modules[k].n.toLowerCase().includes(q)) { found.push([p + SEP + n, k]); if (found.length >= 100) break; }
          if (next.length < 20000) next.push([p + SEP + n, k]);
        }
        if (found.length >= 100) break;
      }
      level = next;
    }
  }
  const r = $('results'); r.replaceChildren(); r.hidden = !q;
  if (!found.length) r.append(el('div', 'dim', '결과 없음'));
  found.forEach(([p, k], i) => { const d = el('div', i ? '' : 'on'); d.append(el('b', '', D.modules[k].n), document.createTextNode('  '), el('span', 'dim', shown(p))); d.onmousedown = e => { e.preventDefault(); pick(i); }; r.append(d); });
}
const pick = i => { if (!found[i]) return; $('results').hidden = true; $('search').blur(); go(found[i][0]); };
$('search').oninput = e => search(e.target.value);
$('search').onfocus = e => e.target.value && search(e.target.value);
$('search').onblur = () => { $('results').hidden = true; };
$('search').onkeydown = e => {
  if (e.key === 'Enter') pick(fi);
  else if (e.key === 'Escape') e.target.blur();
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const c = $('results').children; c[fi]?.classList.remove('on'); fi = Math.max(0, Math.min(found.length - 1, fi + (e.key === 'ArrowDown' ? 1 : -1))); c[fi]?.classList.add('on'); c[fi]?.scrollIntoView({ block: 'nearest' }); }
};
addEventListener('keydown', e => {
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); $('search').focus(); }
  else if (e.key === 'f' || e.key === 'F') fit();
  else if (e.key === 'Escape') { sel = hl = null; $('side').hidden = true; draw(); syncTree(); }
});

/* ---------- 표 (FF 리포트, 분석 메시지) ---------- */
let sortKey = 'tot', sortDir = -1;
function ffReport() {
  const cols = [['n', '모듈'], ['use', '>인스턴스'], ['ff', '>FF 비트 (자체)'], ['tot', '>FF 비트 (자체×인스턴스)'], ['tff', '>FF 비트 (하위 포함)'], ['mem', '>메모리 비트'], ['lat', '>래치 비트'], ['file', '파일']];
  const rows = D.modules.filter(m => m.k === 'm' && m.use).map(m => ({ ...m, tot: m.ff * m.use }));
  rows.sort((a, b) => (a[sortKey] > b[sortKey] ? 1 : a[sortKey] < b[sortKey] ? -1 : 0) * sortDir);
  const t = table(cols.map(c => c[1] + (c[0] === sortKey ? (sortDir < 0 ? ' ▾' : ' ▴') : '')), rows.slice(0, 3000).map(m => cols.map(([k]) => k === 'n' ? m.n + (m.p.length ? ` #(${m.p.map(p => p.join('=')).join(', ').slice(0, 80)})` : '') : typeof m[k] === 'number' ? full(m[k]) : m[k])));
  [...t.tHead.rows[0].cells].forEach((c, i) => { c.onclick = () => { const k = cols[i][0]; sortDir = sortKey === k ? -sortDir : k === 'n' || k === 'file' ? 1 : -1; sortKey = k; ffReport(); }; });
  const top = D.modules[D.tops[0].m];
  $('tblTitle').textContent = `FF 리포트: ${top.n} 전체 FF ${full(top.tff)}비트`;
  $('tbl').replaceChildren(el('p', 'dim', 'RTL 기준 추정치라 합성 결과와 다를 수 있습니다. 메모리 배열은 FF에 넣지 않았습니다.'), t);
  $('bCsv').hidden = false; if (!$('dlgTable').open) $('dlgTable').showModal();
}
$('bFF').onclick = () => D && ffReport();
$('bCsv').onclick = async () => {
  const r = await fetch('/api/ff.csv', { headers: { 'X-Token': token } }), a = el('a');
  a.href = URL.createObjectURL(await r.blob()); a.download = `ff_${D.tops[0].n}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$('bClose').onclick = () => $('dlgTable').close();
$('bIssues').onclick = () => {
  const t = $('tbl'); t.replaceChildren(); $('tblTitle').textContent = '분석 메시지'; $('bCsv').hidden = true;
  const bb = D.modules.filter(m => m.k === 'b' && m.use);
  if (D.errors) t.append(el('h4', '', `문법 오류 ${full(D.errors)}건`), table(['파일', '>줄', '내용'], D.problems));
  if (D.dups.length) t.append(el('h4', '', `중복 정의된 모듈 ${D.dups.length}개`), el('p', 'dim', '첫 번째 파일을 사용했습니다. 다른 쪽을 쓰려면 폴더 열기의 고급 옵션에서 경로를 제외하세요.'), table(['모듈', '사용한 파일', '무시한 파일'], D.dups.map(d => [d[0], d[1], d.slice(2).join(', ')])));
  if (bb.length) t.append(el('h4', '', `정의가 없는 모듈 ${bb.length}개`), table(['모듈', '>인스턴스'], bb.sort((a, b) => b.use - a.use).map(m => [m.n, full(m.use)])));
  $('dlgTable').showModal();
};

/* ---------- 폴더 열기 ---------- */
let curDir = '';
async function browse(p) {
  try {
    const r = await api('/api/browse?path=' + encodeURIComponent(p)); curDir = r.path; $('path').value = r.path; $('openErr').textContent = '';
    const d = $('dirs'); d.replaceChildren();
    const add = (t, to) => { const x = el('div', '', t); x.onclick = () => browse(to); d.append(x); };
    if (r.parent != null) add('⬑ 상위 폴더', r.parent);
    const base = r.path === '/' ? '' : r.path.replace(/\/$/, '') + '/';
    r.dirs.forEach(n => add('📁 ' + n, r.path === '/' && /^[A-Z]:\/$/.test(n) ? n : (base || (/^[A-Z]:/.test(n) ? '' : '/')) + n));
    if (r.rtl) d.append(el('div', 'dim', `이 폴더에 Verilog 파일 ${r.rtl}개`));
    d.scrollTop = 0;
  } catch (e) { $('openErr').textContent = e.message; }
}
const split = a => (a || []).join('\n');
function openDialog(o) {
  if (o) openDialogFill(o);
  if (!$('dlgOpen').open) $('dlgOpen').showModal();
  browse((o && o.root) || curDir);
}
$('bOpen').onclick = () => openDialog();
$('bCancel').onclick = () => $('dlgOpen').close();
$('bGo').onclick = () => browse($('path').value);
$('path').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); browse($('path').value); } };
$('openForm').onsubmit = e => e.preventDefault();
$('bAnalyze').onclick = async () => {
  const b = $('bAnalyze'); b.disabled = true; b.textContent = '분석 중…'; $('openErr').textContent = '';
  try {
    const q = new URLSearchParams({ root: $('path').value, excludes: $('oEx').value, defines: $('oDef').value, incs: $('oInc').value, filelists: $('oF').value, top: $('oTop').value.trim(), single: $('oSingle').checked ? '1' : '0' });
    const d = await api('/api/open', { method: 'POST', body: q.toString() }); $('dlgOpen').close(); await load(d);
  } catch (e) { $('openErr').textContent = e.message; }
  b.disabled = false; b.textContent = '이 폴더 분석';
};

async function load(d) {
  D = d; mods = new Map(); topIdx = 0; root = null; treeOpen.clear(); $('side').hidden = true; resetState();
  const s = $('topSel'); s.replaceChildren(); s.hidden = false;
  d.tops.forEach((t, i) => { const o = el('option', '', `${t.n} (하위 ${full(d.modules[t.m].ti)})`); o.value = i; s.append(o); });
  const bb = d.modules.filter(m => m.k === 'b' && m.use).length, n = d.errors + d.dups.length + bb;
  $('bIssues').hidden = !n; $('bIssues').textContent = `분석 메시지 ${full(n)}`;
  document.title = d.tops[0].n + ' - ' + appName;
  await start();
}
const start = () => busy('배치 중…', async () => { const t = D.tops[topIdx].n; S.open.add(t); treeOpen.add(t); await relayout(); syncTree(); fit(); });
$('topSel').onchange = e => { topIdx = +e.target.value; root = null; $('side').hidden = true; resetState(); start(); };
$('bFit').onclick = fit;
$('bFold').onclick = () => { if (!D) return; resetState(); start(); };
$('bMore').onclick = () => root && busy('배치 중…', async () => {
  const add = [], walk = L => L.boxes.forEach(b => b.inner ? walk(b.inner) : !b.b.stack && D.modules[b.b.mod].kids.length && add.push(b.b.path)); walk(root);
  if (add.length > 150) throw new Error(`블록 ${add.length}개를 한 번에 펼치면 너무 큽니다. 필요한 블록의 + 를 눌러 주세요`);
  add.forEach(p => S.open.add(p)); await relayout(); fit();
});
document.querySelectorAll('[data-o]').forEach(c => {
  const k = c.dataset.o; c.checked = O[k];
  c.onchange = () => { O[k] = c.checked; try { localStorage.setItem('viewerOptions', JSON.stringify(O)); } catch { /* 저장 불가 환경 */ } theme(); if (root && k !== 'dark') busy('배치 중…', async () => { await relayout(); fit(); }); };
});
document.addEventListener('pointerdown', e => { if (!$('opts').contains(e.target)) $('opts').open = false; });
function theme() { C = O.dark ? DARK : LIGHT; document.documentElement.classList.toggle('dark', O.dark); draw(); }

theme();
(async () => {
  try {
    const s = await api('/api/state');
    appName = document.title = document.querySelector('.logo').textContent = s.app;
    if (s.design) { curDir = s.options.root; openDialogFill(s.options); await load(s.design); }
    else { openDialog(s.options); if (s.error) $('openErr').textContent = s.error; }
  } catch (e) { $('busy').textContent = '오류: ' + e.message + ' (실행 창에 표시된 주소로 다시 열어 주세요)'; $('busy').hidden = false; }
})();
function openDialogFill(o) { $('oEx').value = split(o.excludes); $('oDef').value = split(o.defines); $('oInc').value = split(o.incs); $('oF').value = split(o.filelists); $('oTop').value = o.top || ''; $('oSingle').checked = o.single; }
