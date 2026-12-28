'use strict';
// 화면. 서버가 준 설계 모델을 펼침 상태에 맞게 배치하고 캔버스에 그린다.

// 구버전 Firefox(RHEL 8 초기판은 60/68)에 없는 기능을 채운다. 이 파일에서는 ?. ?? ||= 문법도 쓰지 않는다.
const fill = (o, name, f) => { if (!o[name]) Object.defineProperty(o, name, { value: f, writable: true, configurable: true }); };
fill(Array.prototype, 'at', function (i) { return this[i < 0 ? this.length + i : i]; });
fill(Array.prototype, 'flatMap', function (f) { return [].concat(...this.map(f)); });
fill(Object, 'fromEntries', list => { const o = {}; for (const [k, v] of list) o[k] = v; return o; });
fill(Element.prototype, 'replaceChildren', function (...c) { this.textContent = ''; this.append(...c); });
fill(window, 'ResizeObserver', class {
  constructor(f) { this.f = f; }
  observe(e) {
    let was = '';
    const look = () => { const now = e.clientWidth + ',' + e.clientHeight; if (now !== was) { was = now; this.f(); } requestAnimationFrame(look); };
    look();
  }
});
if (!window.HTMLDialogElement) for (const d of document.querySelectorAll('dialog')) {
  d.classList.add('old');
  Object.defineProperty(d, 'open', { get: () => d.hasAttribute('open') });
  d.showModal = () => { d.setAttribute('open', ''); const f = d.querySelector('input,button,select'); if (f) f.focus(); };
  d.close = () => d.removeAttribute('open');
  addEventListener('keydown', e => { if (e.key === 'Escape' && d.open) { e.stopImmediatePropagation(); d.close(); } }, true);
}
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
let past = [], posV = 0;                 // 옮기기 되돌리기 기록
let S;                                  // 펼침 상태
const resetState = () => { S = { open: new Set(), groups: new Set(), unstacked: new Set(), pos: new Map(), focus: new Map() }; past = []; cache.clear(); nodes.clear(); sel = null; hl = null; };
const O = { brief: true, simple: true, hideClk: true, stack: true, group: true, hideNc: false, logic: false, proto: true, auto: true, dark: false, color: 'type', editor: '' };
// 옵션과 뷰는 실행할 때마다 포트가 바뀌므로 브라우저 대신 실행 파일 쪽에 저장한다.
const store = (key, val) => api('/api/store?key=' + encodeURIComponent(key), val === undefined ? {} : { method: 'POST', body: JSON.stringify(val) });
const brief = () => O.brief && O.simple;   // 큰 흐름만 보는 기본 화면
const saveOptions = () => store('options', O).catch(e => console.warn(e.message));

const modNow = new Map();                // 이미 받은 모듈 상세
const getMod = id => {
  if (!mods.has(id)) {
    const now = modNow, p = api('/api/module?id=' + id).then(md => {
      md.netDom = new Map(); for (let i = 0; i < md.nd.length; i += 2) md.netDom.set(md.nd[i], md.nd[i + 1]);
      md.netRst = new Map(); for (let i = 0; i < md.rnd.length; i += 2) md.netRst.set(md.rnd[i], md.rnd[i + 1]);
      md.mod = id; now.set(id, md); return md;
    });
    p.catch(() => mods.delete(id)); mods.set(id, p);
  }
  return mods.get(id);
};

/* ---------- 숨긴 포트 ---------- */
// 모듈 이름 -> 체크를 푼 포트 이름들. 같은 모듈의 모든 인스턴스에 적용하고 설계 폴더마다 저장한다.
let H = new Map();
const isOn = (md, i) => { const h = H.get(D.modules[md.mod].n); return !h || !h.has(md.ports[i].n); };
const packHidden = () => [...H].filter(([, s]) => s.size).map(([n, s]) => [n, [...s]]);
const loadHidden = list => { H = new Map((list || []).map(([n, a]) => [n, new Set(a)])); };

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

// 간단히 보기: 블록마다 들어오는 쪽과 나가는 쪽 연결점을 하나씩만 둔다.
function bundledPorts(md) {
  return ['W', 'E'].map(side => {
    const m = md.ports.map((p, i) => i).filter(i => sideOf(md.ports[i].d) === side && isOn(md, i) && !(O.hideClk && roleOf(md.ports[i])));
    return { key: side, m, side, bundle: true, label: side === 'W' ? 'Inputs' : m.some(i => md.ports[i].d !== 'o') ? 'I/Os' : 'Outputs', w: m.reduce((s, i) => s + md.ports[i].w, 0), role: '' };
  }).filter(p => p.m.length);
}
// 블록에 보일 포트 목록. 묶음 하나가 포트 하나로 보인다.
function visiblePorts(path, md) {
  const out = [], P = md.ports;
  for (const dirs of [['i', '?'], ['f'], ['o'], ['b']]) {
    const idx = P.map((p, i) => i).filter(i => dirs.includes(P[i].d) && isOn(md, i) && !(O.hideClk && roleOf(P[i])));
    if (!idx.length) continue;
    const groups = O.group && idx.length > 8 && dirs[0] !== 'f' ? splitByPrefix(idx, P) : idx.map(i => [i]);
    for (const m of groups) {
      const pre = commonPrefix(m.map(i => P[i].n)), key = dirs[0] + ':' + P[m[0]].n + ':' + m.length;
      const open = m.length > 1 && S.groups.has(path + SEP + SEP + key);
      if (m.length === 1 || open)
        m.forEach((i, k) => out.push({ key: 'p' + i, group: open ? key : null, first: k === 0, m: [i], label: P[i].n, w: P[i].w, d: P[i].d, side: sideOf(P[i].d), role: roleOf(P[i]) }));
      else
        out.push({ key, group: key, closed: true, m, label: m.rest ? 'others' : pre + '*', w: m.reduce((s, i) => s + P[i].w, 0), d: P[m[0]].d, side: sideOf(P[m[0]].d), role: '' });
    }
  }
  return out;
}
const portText = p => p.pin ? p.label : p.bundle ? `${p.label} (${p.m.length})` : p.label + (p.closed ? ` (${p.m.length})` : p.w > 1 ? ` [${p.w - 1}:0]` : '');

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

/* ---------- 클럭, 리셋 도메인 ---------- */
const DOM = { clk: ['doms', 'netDom'], rst: ['rdoms', 'netRst'] };
const NORST = SEP + 'No reset';
// 모듈 안 도메인 번호를 top에서 본 클럭 이름으로 바꾼다. 모듈 상세를 아직 받지 않은 상위는 없다(위에서부터 배치한다).
function domName(path, md, d, kind = 'clk') {
  const [DS, ND] = DOM[kind], named = (p, n) => p.replace(SEP, '\v').split(SEP).join('.').replace('\v', SEP) + (p.includes(SEP) ? '.' : SEP) + n;
  for (;;) {
    const [name, port, , sel] = md[DS][d], me = nodes.get(path);
    if (!name) return NORST;
    if (port < 0 || !me) return named(path, name);
    const pm = modNow.get((nodes.get(me.parent) || { mod: D.tops[topIdx].m }).mod), c = me.inst.c;
    if (sel) {   // 구조체 포트의 한 필드: 구조체 신호가 만들어진 곳까지 올라간다
      let port2 = port, q = me, m = pm;
      for (;;) {
        const k = q.inst.c.findIndex((x, i) => i % 2 === 0 && x === port2); if (k < 0) return named(path, name);
        const n = q.inst.c[k + 1], next = nodes.get(q.parent), up2 = m.ports.findIndex(x => x.net === n && x.d === 'i');
        if (up2 < 0 || !next) return named(q.parent, m.nets[n][0] + sel);
        port2 = up2; q = next; m = modNow.get((nodes.get(q.parent) || { mod: D.tops[topIdx].m }).mod);
      }
    }
    let up; for (let i = 0; i < c.length && up == null; i += 2) if (c[i] === port) up = pm[ND].get(c[i + 1]);
    if (up == null) return named(path, name);
    path = me.parent; md = pm; d = up;
  }
}
const SLOT = { light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'], dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'] };
let domains = [];                        // [이름, 비트] 비트가 많은 순. 앞의 8개만 고유 색을 갖는다.
let bare = 0;                            // 리셋 없는 FF 비트
const NONE = () => O.dark ? '#5a5a5a' : '#c4c4c4';
const domColor = n => { if (n === NORST) return NONE(); const i = domains.findIndex(d => d[0] === n); return i >= 0 && i < 8 ? SLOT[O.dark ? 'dark' : 'light'][i] : C.dim; };
const mix = new Map();                   // 경로 -> [[도메인, 비트]]
function domainMix(b, kind) {
  const key = kind + b.path; if (mix.has(key)) return mix.get(key);
  const md = modNow.get(b.mod); if (!md) return [];
  const t = new Map(); md[DOM[kind][0]].forEach(([, , bits], d) => { if (bits) { const n = domName(b.path, md, d, kind); t.set(n, (t.get(n) || 0) + bits); } });
  const out = [...t].sort((a, c) => c[1] - a[1]); mix.set(key, out); return out;
}
const short = n => shown(n.split(SEP).slice(1).join(SEP));   // top 이름은 생략
const tail = n => { const a = short(n).split('.'); return a.length > 3 ? '…' + a.slice(-2).join('.') : a.join('.'); };

/* ---------- FF 히트맵 ---------- */
const RAMP = ['#cce3fd', '#b6d5f8', '#9dc8f7', '#84b9f3', '#6aabf1', '#519ced', '#338ced', '#257de0', '#2370cd', '#1b64be', '#1757ac'];
const RAMPD = ['#0e3d7e', '#0f4a96', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3'];
let heatMax = 1;
const ffOf = b => D.modules[b.mod].tff * (b.stack || 1);
function heatFill(v) {
  if (!v) return null;
  const R = O.dark ? RAMPD : RAMP, i = Math.round(Math.sqrt(Math.min(1, v / heatMax)) * (R.length - 1));
  return { fill: R[i], ink: O.dark ? (i > 6 ? '#0b0b0b' : '#ffffff') : i > 6 ? '#ffffff' : '#191919' };
}
function afterLayout() {
  heatMax = 1; mix.clear();
  (function walk(L) { for (const b of L.boxes) b.inner ? walk(b.inner) : heatMax = Math.max(heatMax, ffOf(b.b)); })(root);
  legend();
}
function legend() {
  const g = $('legend'); g.hidden = O.color === 'none' && !brief() || !D; g.replaceChildren(); if (g.hidden) return;
  if (O.color !== 'none') colorKey(g);
  if (brief()) for (const [a, t] of [['→', 'Data one way'], ['↔', 'Data both ways']]) { const r = el('div', 'key'); r.append(el('b', 'dirs', a), el('span', '', t)); g.append(r); }
}
function colorKey(g) {
  if (O.color === 'ff') {
    const bar = el('div', 'ramp'); (O.dark ? RAMPD : RAMP).forEach(c => { const i = el('i'); i.style.background = c; bar.append(i); });
    const ax = el('div', 'ends'); ax.append(el('span', '', '0'), el('span', '', full(heatMax)));
    g.append(el('b', '', 'FF bits (incl. children)'), bar, ax, el('div', 'dim', 'Visible blocks, square-root scale'));
  } else if (O.color === 'type') {
    const has = D.modules[D.tops[topIdx].m].has || [0, 0, 0];
    g.append(el('b', '', 'Block type'));
    for (const [c, t, n] of [[KIND().fsm, 'FSM', full(has[0])], [KIND().fifo, 'FIFO', full(has[1])], [KIND().mem, 'Memory', full(has[2])], [C.box, 'Other logic', '']]) {
      const r = el('div', 'key'), i = el('i', 'edge'); i.style.background = c; r.append(i, el('span', '', t), el('span', 'dim', n)); g.append(r);
    }
    const r = el('div', 'key'), i = el('i', 'edge dash'); i.style.background = C.black; r.append(i, el('span', '', 'Undefined module')); g.append(r);
  } else {
    g.append(el('b', '', O.color === 'clk' ? 'Clock domains (FF bits)' : 'Reset domains (FF bits)'));
    domains.slice(0, 8).forEach(([n, b]) => { const r = el('div', 'key'), i = el('i'); i.style.background = domColor(n); r.append(i, el('span', '', tail(n)), el('span', 'dim', full(b))); r.title = shown(n); g.append(r); });
    if (domains.length > 8) { const r = el('div', 'key'), i = el('i'); i.style.background = C.dim; r.append(i, el('span', '', `${domains.length - 8} others`), el('span', 'dim', full(domains.slice(8).reduce((s, d) => s + d[1], 0)))); g.append(r); }
    if (bare) { const r = el('div', 'key'), i = el('i'); i.style.background = NONE(); r.append(i, el('span', '', 'No reset'), el('span', 'dim', full(bare))); g.append(r); }
    if (O.color !== 'clk') return;
    const r = el('div', 'key'); r.append(el('i', 'cdc'), el('span', '', 'Connection with CDC candidates')); g.append(r);
  }
}

/* ---------- 배치 ---------- */
const HEAD = 34, FOOT = 18, PH = 17, elk = new ELK({ workerUrl: '/elk-worker.js' });
const mctx = document.createElement('canvas').getContext('2d');
// Times New Roman이 없는 RHEL에서는 글자 폭이 같은 Liberation Serif가 대신 쓰인다. 한글 경로만 바탕체 계열로 나온다.
const FONT = '"Times New Roman","Liberation Serif","Nimbus Roman",Batang,"Noto Serif CJK KR",serif';
const BIG = 200;                          // 이보다 큰 글자는 이 크기로 놓고 확대해 그린다 (브라우저의 글자 크기 한계를 피하고 윤곽선으로 그려진다)
const textW = (t, px, bold) => { const p = Math.min(px, BIG); mctx.font = `${bold ? '600 ' : ''}${p}px ${FONT}`; return mctx.measureText(t).width * px / p; };
const cache = new Map();                // 경로 -> { sig, layout }
const nodes = new Map();                // 경로 -> { mod, inst, parent } (강조 추적과 검색용)

let hideV = 0;                          // 숨긴 포트가 바뀔 때마다 늘린다
const under = (set, path) => [...set].filter(x => x === path || x.startsWith(path + SEP)).sort().join('\f');
const baseSig = path => [brief(), O.simple, O.hideClk, O.stack, O.group, O.hideNc, O.logic, O.proto, hideV].join() + '\v' + [S.open, S.groups, S.unstacked].map(s => under(s, path)).join('\v') + '\v' + [...S.focus].filter(([p]) => p === path || p.startsWith(path + SEP)).sort().join('\f') + '\v' + [...S.pos].filter(([p]) => p.startsWith(path + SEP)).map(([p, o]) => p + o.v).sort().join('\f');
const sigOf = path => baseSig(path) + '\v' + ((S.pos.get(path) || {}).v || 0);

/* ---------- 버스 프로토콜 알아보기 ---------- */
// 포트 이름과 구조체 이름만 본다. 요청을 보내는 쪽(마스터)을 알면 선의 방향도 그쪽으로 잡는다.
const HAND = /p?valid|p?vld/, BACK = /p?ready|p?rdy/;
const bare1 = n => n.toLowerCase().replace(/_(i|o|in|out)$/, '');
function protocol(pins) {   // pins: 한쪽 끝의 [포트 이름, 이 끝이 구동하는가, 구조체 이름]
  const N = pins.map(([n, drv, t]) => [bare1(n), drv, t || '']);
  const pick = re => N.map(([n, drv]) => { const m = n.match(re); return m && [m, drv]; }).filter(Boolean);
  // 앞말이 다르면 서로 다른 버스다.
  const made = (name, all, lead, back = []) => {
    const set = l => new Set(l.map(([m]) => m.input.slice(0, m.index) + '|' + (m[1] || ''))).size, v = lead.length ? [lead, 1] : [back, 0];
    return { name, count: Math.max(1, set(v[0])), out: v[0].length ? v[0].some(([, d]) => d) === !!v[1] : null, names: all.map(([m]) => m.input) };
  };
  const ax = pick(/(^|_|axi|axil)(aw|ar|w|r|b)_?(valid|ready|addr|data|len|burst|size|strb|last|resp|id|prot|cache|qos|lock|region|user)$/), addr = ax.filter(([m]) => m[2][0] === 'a');
  if (addr.length && ax.length > addr.length && ax.some(([m]) => /valid|ready/.test(m[3]))) {
    const main = ch => addr.filter(([m]) => m[2] === ch && m[3] === 'valid'), aw = main('aw');
    return made(ax.some(([m]) => /len|burst|last/.test(m[3])) ? 'AXI' : 'AXI-Lite', ax, aw.length ? aw : main('ar'), addr.filter(([m]) => m[3] === 'ready' && m[2] === (addr.some(([q]) => q[2] === 'aw') ? 'aw' : 'ar')));
  }
  const ap = pick(/(^|_|apb)p(sel|enable|addr|write|wdata|rdata|ready|slverr|strb|prot)x?\d*$/), hasP = x => ap.filter(([m]) => m[2] === x);
  if (ap.length > 1 && (hasP('sel').length || hasP('enable').length || hasP('slverr').length)) return made('APB', ap, hasP(hasP('sel').length ? 'sel' : 'enable'), hasP('ready'));
  const ah = pick(/(^|_|ahb)h(trans|addr|wdata|rdata|ready|readyout|resp|burst|size|write|sel|prot)$/), hasH = x => ah.filter(([m]) => m[2] === x);
  if (ah.length > 2 && (hasH('trans').length || hasH('addr').length || hasH('rdata').length)) return made('AHB', ah, hasH(hasH('trans').length ? 'trans' : 'addr'), hasH('rdata'));
  const st = pick(/(^|_|axis)t(valid|ready|data|last|keep|strb|user|id|dest)$/), hasT = x => st.filter(([m]) => m[2] === x);
  if (hasT('valid').length && (hasT('ready').length || hasT('data').length)) return made('AXI-Stream', st, hasT('valid'));
  const tl = N.filter(q => /(^|_)tl(_\w+)?_(h2d|d2h)(_t)?$/.test(q[2]));
  if (tl.length) { const q = tl.filter(x => x[2].includes('h2d')), l = q.length ? q : tl; return { name: 'TL-UL', count: l.length, out: l[0][1] === (q.length > 0), names: tl.map(q => q[0]) }; }
  const wb = pick(/(^|_|wb)(cyc|stb|ack)(_?[iom])*$/), hasW = x => wb.filter(([m]) => m[2] === x);
  if (hasW('cyc').length && hasW('stb').length) return made('Wishbone', wb, hasW('cyc'));
  // 이름이 짝을 이루는 valid/ready
  const back = new Set(N.filter(([n]) => BACK.test(n)).map(([n]) => n.replace(BACK, '#'))), v = N.filter(([n]) => HAND.test(n) && back.has(n.replace(HAND, '#')));
  if (v.length) { const o = v.filter(q => q[1]).length; return { name: 'valid/ready', count: v.length, out: o * 2 === v.length ? null : o * 2 > v.length, soft: true }; }
  return null;
}
const typeOf = p => p.t && p.t.split('.')[0];

// 큰 흐름 화면의 외부 입출력. 같은 블록으로 가는 포트를 버스별, 방향별로 묶어 이름을 붙인다.
function pinPorts(md, blocks, top) {
  const at = new Map(), groups = new Map(), out = [], P = md.ports, w = m => m.reduce((s, i) => s + P[i].w, 0);
  blocks.forEach((b, bi) => { for (const inst of b.insts) for (let k = 1; k < inst.c.length; k += 2) { const n = inst.c[k]; at.has(n) ? at.get(n).add(bi) : at.set(n, new Set([bi])); } });
  const clocks = [];
  P.forEach((p, i) => {
    if (!isOn(md, i)) return;
    if (O.hideClk && roleOf(p)) { if (top) clocks.push(i); return; }
    const to = p.net != null && at.get(p.net), k = to ? [...to].sort((a, b) => a - b).join() : '';
    groups.has(k) ? groups.get(k).push(i) : groups.set(k, [i]);
  });
  const pin = (m, side, label, more) => ({ key: 'n' + m[0] + side, m, side, bundle: true, pin: true, label, w: w(m), role: '', ...more });
  const name = m => {
    if (m.length === 1) return P[m[0]].n + (P[m[0]].w > 1 ? `[${P[m[0]].w - 1}:0]` : '');
    const pre = commonPrefix(m.map(i => P[i].n)).replace(/_+$/, '');
    return m.length === 2 && P[m[0]].n.length + P[m[1]].n.length < 24 ? m.map(i => P[i].n).join(', ') : pre.length > 1 ? `${pre}* (${m.length})` : `${P[m[0]].n} +${m.length - 1}`;
  };
  for (let [k, m] of groups) {
    const n = k ? k.split(',').length : 0, wide = n > 3 ? { far: n } : {};
    for (let guard = 0; guard < 6; guard++) {
      const q = protocol(m.map(i => [P[i].n, P[i].d === 'i', typeOf(P[i])])); if (!q || q.soft) break;
      const names = new Set(q.names), mine = m.filter(i => names.has(bare1(P[i].n))), pre = commonPrefix(mine.map(i => P[i].n)).replace(q.name === 'TL-UL' ? /_?tl(_[a-z]*)?$/ : /_?(a|aw|ar|p|h|t)?$/, '');
      if (!mine.length) break;
      out.push(pin(mine, q.out === false ? 'E' : 'W', pre.length > 1 && q.count === 1 ? `${pre} (${q.name})` : protoName(q), { bus: 1, ...wide })); m = m.filter(i => !mine.includes(i));
    }
    for (const side of ['W', 'E']) { const g = m.filter(i => sideOf(P[i].d) === side); if (g.length) out.push(pin(g, side, name(g), wide)); }
  }
  const res = [];
  for (const side of ['W', 'E']) {   // 많으면 버스와 폭이 넓은 것부터 남기고 나머지는 한데 묶는다
    const g = out.filter(p => p.side === side).sort((a, b) => (b.bus || 0) - (a.bus || 0) || (a.far || 0) - (b.far || 0) || b.w - a.w), most = top ? 8 : 4, rest = g.length > most ? g.splice(top ? most - 1 : g.filter(p => p.bus).length) : [];   // 펼친 하위 블록에서는 버스만
    res.push(...g); if (rest.length) { const m = rest.flatMap(p => p.m); res.push(pin(m, side, `${m.length} more ${side === 'W' ? 'inputs' : 'outputs'}`, { far: 99 })); }
  }
  for (const side of ['W', 'E']) { const g = clocks.filter(i => sideOf(P[i].d) === side); if (g.length > 6) res.push(pin(g, side, `${g.length} clocks and resets`, { far: 99, clock: 1 })); else for (const i of g) res.push(pin([i], side, P[i].n, { far: 99, clock: 1 })); }
  for (const p of res) if (p.far && p.far < 99) p.label += ` to ${p.far} blocks`;
  return res;
}
const protoName = p => (p.count > 1 ? p.count + ' ' : '') + p.name;

// 모듈 안 net을 블록 포트 사이의 선으로 바꾼다.
function makeEdges(md, blocks, blockPorts, ownPorts, used) {
  const ends = md.nets.map(() => []);
  const lookup = vis => { const m = new Map(); for (const p of vis) for (const i of p.m) m.set(i, p); return m; };
  const own = lookup(ownPorts);
  md.ports.forEach((p, i) => { const v = own.get(i); if (v && p.net != null) ends[p.net].push({ b: -1, p: v, i, drv: p.d === 'i', bi: p.d === 'b' || p.d === 'f' }); });
  blocks.forEach((b, bi) => {
    const look = lookup(blockPorts[bi].vis), P = blockPorts[bi].md.ports;
    for (const inst of b.insts) for (let k = 0; k < inst.c.length; k += 2) {
      const v = look.get(inst.c[k]); if (!v) continue;
      const d = P[inst.c[k]].d;
      ends[inst.c[k + 1]].push({ b: bi, p: v, i: inst.c[k], drv: d === 'o', bi: d === 'b' || d === 'f' });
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
      const swap = (a.b === -1 && a.p.side === 'E') || (b.b === -1 && b.p.side === 'W'); if (swap) [a, b] = [b, a];
      if ((a.b === -1 && a.p.side === 'E') || (b.b === -1 && b.p.side === 'W')) continue;
      if (a.b === b.b && a.p === b.p) continue;
      if (O.simple && a.b === b.b) continue;
      const k = a.b + '/' + a.p.key + '>' + b.b + '/' + b.p.key;
      let e = edges.get(k);
      if (!e) edges.set(k, e = { a, b, nets: [], pins: [[], []], bits: 0, role, toA: false, toB: false });
      // 화살촉은 신호를 받는 쪽에만. 구동하는 쪽을 모르는 inout 연결은 양쪽에 그린다.
      if (swap || !s.drv) e.toA = true;
      if (!swap || !s.drv) e.toB = true;
      e.nets.push(n); e.bits += w; e.pins[0].push([a, n]); e.pins[1].push([b, n]); if (e.role !== role) e.role = '';
    }
  });
  // 양 끝 포트 이름으로 프로토콜을 정한다. 이름이 갈리면 정식 버스로 알아본 쪽을 믿는다.
  const know = e => {
    const all = [0, 1].map(s => protocol([...new Map(e.pins[s].filter(([q]) => q.b !== -2).map(([q, n]) => {
      const p = q.b < 0 ? md.ports[q.i] : blockPorts[q.b].md.ports[q.i];
      return [q.i + '/' + n, [p.n, q.b < 0 ? q.drv : p.d === 'o', typeOf(p)]];
    })).values()]));
    const s = all[0] && (!all[0].soft || !all[1] || all[1].soft) ? 0 : 1, p = all[s];
    // 메모리와의 연결은 메모리를 쓰는 쪽에서 나가는 것으로 본다.
    const mem = q => q.b >= 0 && D.modules[blocks[q.b].mod].ty === 'mem';
    if (!p && mem(e.a) !== mem(e.b)) e.lead = mem(e.b) ? 'a' : 'b';
    delete e.pins; if (p) { e.proto = p; e.lead = p.out == null ? null : (s === 0) === p.out ? 'a' : 'b'; }
    return e;
  };
  if (!O.simple) return [...edges.values()].map(know);
  // 두 블록 사이의 양방향 연결은 선 하나로 합친다. 비트가 많은 쪽을 선의 방향으로 쓴다.
  const pair = new Map();
  for (const e of [...edges.values()].sort((a, b) => b.bits - a.bits)) {
    // 펼친 블록과 외부 입출력은 핀마다 따로 잇고, 한 핀의 양방향은 합친다.
    const ex = q => brief() && q.b >= 0 && blockPorts[q.b].inner ? '/' + q.p.key : '', key = (p, q) => p.b + ex(p) + '>' + q.b + ex(q);
    if (brief() && (e.a.b === -1 || e.b.b === -1)) {
      const k = [e.a, e.b].map(q => q.b === -1 ? q.p.key : q.b + ex(q)).join('>'), o = pair.get(k); if (!o) { pair.set(k, e); continue; }
      const [m, z] = o.toA && !o.toB ? [e, o] : [o, e]; m.back = z.nets; m.pins[0].push(...z.pins[0]); m.pins[1].push(...z.pins[1]); m.bits = e.bits + o.bits; m.toA = m.toB = true; pair.set(k, m); continue;
    }
    const twin = e.a.b >= 0 && e.b.b >= 0 && pair.get(key(e.b, e.a));
    if (twin) { twin.back = e.nets; twin.ret = e; twin.pins[0].push(...e.pins[1]); twin.pins[1].push(...e.pins[0]); twin.bits += e.bits; twin.toA = twin.toA || e.toB; twin.toB = twin.toB || e.toA; } else pair.set(key(e.a, e.b) + (e.a.b < 0 || e.b.b < 0 ? e.a.p.key + e.b.p.key : ''), e);
  }
  // 요청을 보내는 블록이 왼쪽에 오도록 선의 앞뒤를 바꾼다.
  return [...pair.values()].map(know).map(({ ret, ...e }) => ret && e.lead === 'b' ? { ...e, a: ret.a, b: ret.b, nets: e.back, back: e.nets, toA: e.toB, toB: e.toA, lead: 'a' } : e);
}
// 큰 흐름만 남긴다: 겹치는 버스는 하나로, 여러 블록에 퍼지는 외부 신호는 이름만.
function mainFlow(edges, md) {
  const bus = e => e.proto && !e.proto.soft, kept = edges.filter(e => !(e.a.b === -1 && e.a.p.far || e.b.b === -1 && e.b.p.far));
  // 마스터 -> 디코더 -> 슬레이브가 있으면 마스터 -> 슬레이브로 바로 가는 같은 버스는 겹쳐 그리지 않는다.
  const next = new Map(); for (const e of kept) if (bus(e) && e.b.b >= 0) { const k = e.proto.name + e.a.b; next.has(k) ? next.get(k).set(e.b.b, e) : next.set(k, new Map([[e.b.b, e]])); }
  const inNext = (e, m, b) => { const t = next.get(e.proto.name + m); return !!t && t.has(b); };
  const out = [];
  for (const e of kept) {
    const n = bus(e) && next.get(e.proto.name + e.a.b), mid = n && e.b.b >= 0 && [...n.keys()].find(m => m !== e.b.b && !inNext(e, m, e.a.b) && inNext(e, m, e.b.b));
    if (mid != null && mid !== false) { const t = next.get(e.proto.name + mid).get(e.b.b); (t.also = t.also || []).push(e); } else out.push(e);
  }
  // 화살표는 데이터가 가는 방향이다. ready만 되돌아오는 valid/ready는 한 방향으로 본다.
  for (const e of out) if (e.back && e.proto && e.proto.soft && e.lead) { const back = e.lead === 'a' ? e.back : e.nets; if (back.reduce((s, n) => s + md.nets[n][1], 0) <= e.proto.count) { e.toA = e.lead === 'b'; e.toB = !e.toA; } }
  return out;
}
const allNets = e => e.back || e.also ? [...new Set([...e.nets, ...(e.back || []), ...(e.also || []).flatMap(allNets)])] : e.nets;

const DP = 9;                            // 간단히 보기에서 블록 안 포트 목록의 줄 간격
// 긴 이름은 밑줄에서 두 줄로 나눈다. 블록이 좁아져 같은 화면에서 글자가 더 크게 보인다.
function nameLines(n) {
  if (n.length < 15) return [n];
  let best = 0; for (let i = 3; i < n.length - 2; i++) if (n[i - 1] === '_' && Math.abs(i - n.length / 2) < Math.abs(best - n.length / 2)) best = i;
  return best > n.length * .2 && best < n.length * .8 ? [n.slice(0, best), n.slice(best)] : [n];
}
function collapsedBox(b, vis, detail, sameW) {
  if (detail) {
    // 블록 크기는 이름에 맞추고, 포트가 많으면 블록 대신 포트 글자를 줄인다. 확대하면 읽을 수 있다.
    const m = D.modules[b.mod], n = side => detail.filter(p => p.side === side), wid = l => Math.max(0, ...l.map(p => textW(portText(p), 5.5)));
    const t = nameLines(m.n), head = 34 + (t.length - 1) * 14, rows = Math.max(n('W').length, n('E').length), pw = wid(n('W')) + wid(n('E')), over = Math.max(...t.map(x => textW(x, 17, true))) + 20;
    if (sameW) { const w = Math.ceil(sameW), pf = Math.min(1, 38 / (rows * DP), (w - 22) / pw); return { w, h: 34 + 14 + 40 + FOOT - 10, head, pf, title: t }; }
    const w = Math.ceil(Math.max(124, over, Math.max(...t.map(x => textW(x, 14, true))) + (m.ty ? 78 : 52), Math.min(190, pw + 26))), pf = Math.min(1, 108 / (rows * DP), (w - 22) / pw);
    return { w, h: Math.ceil(head + Math.max(36, rows * DP * pf + 4) + FOOT), head, pf, title: t };
  }
  const m = D.modules[b.mod], L = vis.filter(p => p.side === 'W'), R = vis.filter(p => p.side === 'E');
  const lw = Math.max(0, ...L.map(p => textW(portText(p), 10))), rw = Math.max(0, ...R.map(p => textW(portText(p), 10)));
  return { w: Math.ceil(Math.max(120, textW(m.n, 14, true) + 46, lw + rw + 44)), h: HEAD + Math.max(1, L.length, R.length) * PH + FOOT };
}

// 살짝 어긋나 생긴 작은 계단은 선이 붙는 자리를 옮겨 곧게 편다.
function straighten(lines, boxes) {
  const free = (e, x0, x1, y) => lines.every(o => o === e || o.pts.every((q, i) => { if (!i) return true; const p = o.pts[i - 1]; return Math.abs(p[1] - q[1]) > .5 || Math.abs(p[1] - y) > 7 || Math.max(p[0], q[0]) < x0 || Math.min(p[0], q[0]) > x1; }));
  for (const e of lines) {
    const p = e.pts; if (p.length !== 4 || e.dots.length || Math.abs(p[1][0] - p[2][0]) > .5 || Math.abs(p[0][1] - p[3][1]) > 14) continue;
    for (const [end, i, y] of [[e.b, 3, p[0][1]], [e.a, 0, p[3][1]]]) {
      const b = end.b >= 0 && boxes[end.b]; if (!b || !b.detail || y < b.y + 6 || y > b.y + b.h - 6) continue;
      if (!free(e, Math.min(p[0][0], p[3][0]), Math.max(p[0][0], p[3][0]), y)) continue;
      e.pts = [[p[0][0], y], [p[3][0], y]]; e.bb = bounds(e.pts); break;
    }
  }
}
const LAYOUTS = [
  { 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX' },
  { 'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST' },
  { 'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST', 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX' },
];
// 배치가 읽기 어려운 정도: 엇갈림, 꺾임, 선 길이, 화면에 맞췄을 때 작아지는 정도
function tangle(g) {
  if (g.tangle) return g.tangle;
  const H = [], V = []; let len = 0, bend = 0, cross = 0;
  g.edges.forEach((e, n) => { for (const s of e.sections) { const q = [s.startPoint, ...(s.bendPoints || []), s.endPoint]; bend += q.length - 2; for (let i = 1; i < q.length; i++) { const a = q[i - 1], b = q[i]; len += Math.abs(a.x - b.x) + Math.abs(a.y - b.y); (Math.abs(a.y - b.y) < .5 ? H : V).push([Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y), e.sources[0], e.targets[0]]); } } });
  for (const h of H) for (const v of V) if (h[4] !== v[4] && h[5] !== v[5] && v[0] > h[0] && v[0] < h[2] && h[1] > v[1] && h[1] < v[3]) cross++;
  const size = Math.max(g.width / 1.7, g.height, 300);
  return g.tangle = (len / size + bend * .12 + cross * .35 + g.edges.length) * size;
}
async function layout(path, modId) {
  const sig = sigOf(path), hit = cache.get(path);
  if (hit && hit.sig === sig) return hit.layout;
  const bsig = baseSig(path), done = base => {
    const res = S.pos.has(path) && !S.focus.has(path) ? arrange(base, S.pos.get(path)) : base;
    cache.set(path, { sig, layout: res, bsig, base });
    return res;
  };
  if (hit && hit.bsig === bsig) return done(hit.base);
  const md = await getMod(modId); let blocks = makeBlocks(path, md);
  let kids = await Promise.all(blocks.map(async b => {
    const cmd = await getMod(b.mod);
    const isOpen = !b.stack && S.open.has(b.path) && cmd.insts.length > 0;
    nodes.set(b.path, { mod: b.mod, inst: b.insts[0], parent: path, stack: b.stack || 0 });
    const inner = isOpen ? await layout(b.path, b.mod) : null;
    const detail = O.simple && !inner ? visiblePorts(b.path, cmd) : null;
    return { md: cmd, vis: inner ? inner.ports : O.simple ? bundledPorts(cmd) : visiblePorts(b.path, cmd), inner, detail };
  }));
  if (brief()) kids.forEach((k, i) => { k.same = blocks.some((b, j) => j !== i && b.mod === blocks[i].mod); });
  let own = brief() ? pinPorts(md, blocks, !path.includes(SEP)) : O.simple ? bundledPorts(md) : visiblePorts(path, md);
  let used = new Set(), edges = makeEdges(md, blocks, kids, own, used), all = 0; const wired = new Set();
  const fi = blocks.findIndex(b => b.path === S.focus.get(path));
  if (fi >= 0) {   // 집중 보기: 고른 블록과 바로 이어진 블록만 남긴다
    const keep = new Set([fi]), at = (e, i) => e.a.b === i || e.b.b === i;
    for (const e of edges) if (at(e, fi)) keep.add(e.a.b).add(e.b.b);
    all = blocks.length; blocks = blocks.filter((b, i) => keep.has(i)); kids = kids.filter((k, i) => keep.has(i)); used = new Set();
    const me = blocks.findIndex(b => b.path === S.focus.get(path));
    if (brief()) own = pinPorts(md, blocks.map((b, i) => i === me ? b : { insts: [] }), !path.includes(SEP)).filter(p => p.m.some(i => blocks[me].insts.some(q => q.c.some((n, k) => k % 2 && n === md.ports[i].net))));
    edges = makeEdges(md, blocks, kids, own, used).filter(e => at(e, me));
  }
  for (const e of edges) for (const q of [e.a, e.b]) used.add(q.b + '/' + q.p.key);
  if (brief()) edges = mainFlow(edges, md);
  for (const e of edges) for (const q of [e.a, e.b]) wired.add(q.b + '/' + q.p.key);
  if (O.hideNc) {
    own = own.filter(p => used.has('-1/' + p.key));
    kids.forEach((k, i) => { if (!k.inner) k.vis = k.vis.filter(p => used.has(i + '/' + p.key)); });
  }
  const deg = new Set(); for (const e of edges) { deg.add(e.a.b); deg.add(e.b.b); }

  const ch = [], loose = [], pid = (b, p) => b + '/' + p.key;
  // 큰 흐름 화면에서는 한 곳에서 나가는 같은 종류의 선을 한 줄기로 모은다. 받는 쪽은 보내는 상대가 똑같은 선끼리만 모아야 없는 연결로 읽히지 않는다.
  const kind = e => e.proto ? e.proto.name : '', spot = q => q.b + (q.b < 0 || !kids[q.b].detail ? '/' + q.p.key : ''), fan = new Map(); if (brief()) for (const e of edges) { const k = spot(e.a) + kind(e); fan.set(k, (fan.get(k) || '') + ',' + spot(e.b)); }
  for (const e of edges) { e.ka = spot(e.a) + kind(e); e.kb = spot(e.b) + kind(e) + '<' + (fan.get(e.ka) || '').split(',').sort(); }
  const joint = (q, i) => q === edges[i].a ? edges[i].ka : edges[i].kb;
  // 간단히 보기에서는 연결선마다 붙는 자리를 따로 두어 선이 겹치지 않게 한다.
  const ends = blocks.map(() => []), eid = (q, i) => { if (q.b < 0 || !kids[q.b].detail) return pid(q.b, q.p); const id = pid(q.b, q.p) + '/' + (brief() ? joint(q, i) : i); if (!ends[q.b].some(x => x[0] === id)) ends[q.b].push([id, q.p.side]); return id; };
  const elkEdges = edges.map((e, i) => ({ id: 'e' + i, sources: [eid(e.a, i)], targets: [eid(e.b, i)] }));
  // 큰 흐름 화면에서는 한 모듈 안의 블록 크기를 통일한다.
  const even = brief() && blocks.map((b, i) => kids[i].inner ? null : nameLines(D.modules[b.mod].n)).filter(Boolean), sameW = even && Math.max(112, ...even.map(t => Math.min(190, Math.max(...t.map(x => textW(x, 17, true))) + 30)));
  const boxes = blocks.map((b, i) => {
    const k = kids[i], size = k.inner ? { w: k.inner.w, h: k.inner.h } : collapsedBox(b, k.vis, k.detail, sameW);
    if (k.detail) size.h = Math.max(size.h, 10 + 10 * Math.max(...['W', 'E'].map(d => ends[i].filter(q => q[1] === d).length)));   // 선이 붙을 자리가 모자라지 않게
    const box = { b, i, ...size, inner: k.inner, detail: k.detail, same: k.same, ports: k.vis.map(p => ({ ...p, nc: !used.has(pid(i, p)) })) };
    if (k.detail) {
      const c = { W: 0, E: 0 }; for (const p of k.detail) p.y = size.head + (c[p.side]++ * DP + 5) * size.pf;
      for (const p of box.ports) p.y = size.h / 2;
    }
    const fixed = k.inner;
    if (!deg.has(i)) loose.push(box);
    else ch.push({
      id: 'b' + i, width: size.w, height: size.h,
      layoutOptions: { 'elk.portConstraints': fixed ? 'FIXED_POS' : 'FIXED_SIDE' },
      ports: k.detail ? ends[i].map(([id, side]) => ({ id, width: 1, height: 1, layoutOptions: { 'elk.port.side': side === 'W' ? 'WEST' : 'EAST' } })) : box.ports.map(p => ({ id: pid(i, p), width: 1, height: 1, ...(fixed ? { x: p.side === 'W' ? 0 : size.w - 1, y: p.y } : {}), layoutOptions: { 'elk.port.side': p.side === 'W' ? 'WEST' : 'EAST' } })),
    });
    return box;
  });
  if (deg.has(-2)) ch.push({ id: 'logic', width: 110, height: 46, layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE' }, ports: [{ id: '-2/in', width: 1, height: 1, layoutOptions: { 'elk.port.side': 'WEST' } }, { id: '-2/out', width: 1, height: 1, layoutOptions: { 'elk.port.side': 'EAST' } }] });
  const bound = own.filter(p => wired.has('-1/' + p.key)), nc = own.filter(p => !wired.has('-1/' + p.key));
  for (const p of bound) ch.push({
    id: 'x' + p.key, width: Math.ceil(textW(portText(p), 10) * (O.simple ? 1.3 : 1)) + 12, height: 14,
    layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE', 'elk.layered.layering.layerConstraint': p.side === 'W' ? 'FIRST' : 'LAST' },
    ports: [{ id: '-1/' + p.key, width: 1, height: 1, layoutOptions: { 'elk.port.side': p.side === 'W' ? 'EAST' : 'WEST' } }],
  });
  const wide = O.proto && edges.some(e => e.proto && !e.proto.soft) ? '100' : '64';   // 프로토콜 이름이 들어갈 자리
  const run = (more = {}) => elk.layout({
    id: 'root', children: ch,
    edges: elkEdges,
    layoutOptions: { ...more,
      'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL', 'elk.separateConnectedComponents': 'false',
      'elk.spacing.nodeNode': '34', 'elk.layered.spacing.nodeNodeBetweenLayers': O.simple ? wide : '46', 'elk.spacing.edgeEdge': O.simple ? '15' : '9', 'elk.layered.spacing.edgeEdgeBetweenLayers': O.simple ? '12' : '9',
      'elk.spacing.edgeNode': '16', 'elk.layered.spacing.edgeNodeBetweenLayers': '16', 'elk.layered.thoroughness': edges.length > 400 ? '2' : '7', 'elk.padding': '[top=0,left=0,bottom=0,right=0]',
    },
  });
  // 1차 배치에서 선이 덜 꼬이는 포트 순서를 얻고, 2차에서 머리글 아래 일정 간격으로 고정한다.
  let g = { width: 0, height: 0, children: [], edges: [] };
  if (ch.length) {
    g = await run();
    // 선이 덜 엇갈리고 화면에 크게 들어가는 배치를 고른다.
    if (O.simple && edges.length > 2 && edges.length <= 120)
      for (const v of LAYOUTS) { const c = await run(v); if (tangle(c) < tangle(g)) g = c; }
    const first = new Map(g.children.map(n => [n.id, n]));
    let again = false;
    for (const box of boxes) {
      const c = !box.inner && !box.detail && ch.find(n => n.id === 'b' + box.i); if (!c) continue;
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
    for (const p of box.ports) if (!box.inner && !box.detail) p.y = py.get(pid(box.i, p)).y;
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
      if (!b.inner && !b.detail) { let l = 0, r = 0; for (const p of b.ports) p.y = HEAD + (p.side === 'W' ? l++ : r++) * PH + 8; }
    }
    H = y + rowH;
  }
  W = Math.max(W, textW(D.modules[modId].n, 15, true) + 130);
  const ports = [], gx = W - padX * 2 - g.width;   // 폭이 늘어난 만큼 오른쪽 경계 포트의 선을 늘린다
  for (const p of bound) { const n = at.get('x' + p.key); ports.push({ ...p, y: n.y + padY + 7, lx: n.x + padX, lw: n.width }); }
  if (O.simple && !brief()) nc.length = 0;
  const ys = { W: H + 14, E: H + 14 };
  for (const p of nc) { ports.push({ ...p, y: ys[p.side], nc: !used.has('-1/' + p.key), lx: null }); ys[p.side] += p.pin ? 24 : PH; }
  if (nc.length) H = Math.max(ys.W, ys.E);
  H += 22;
  const lines = g.edges.map((ge, i) => {
    const pts = []; for (const s of ge.sections) pts.push(s.startPoint, ...(s.bendPoints || []), s.endPoint);
    const xy = pts.map(q => [q.x + padX, q.y + padY]), e = edges[i];
    // 배치 엔진의 포트는 폭이 1이라 선이 테두리에서 1만큼 떨어진다. 화살촉 끝이 테두리에 닿게 맞춘다.
    for (const [q, end] of [[xy[0], e.a], [xy.at(-1), e.b]]) { const b = end.b >= 0 && boxes[end.b]; if (b) q[0] = Math.abs(q[0] - b.x) < Math.abs(q[0] - b.x - b.w) ? b.x : b.x + b.w; else if (end.b === -1) { const n = at.get('x' + end.p.key); q[0] = padX + (end.p.side === 'W' ? n.x + n.width : n.x); } }
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const [x, y] of xy) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return { ...e, pts: xy, bb: [x0, y0, x1, y1], dots: (ge.junctionPoints || []).map(q => [q.x + padX, q.y + padY]) };
  });
  if (O.simple) straighten(lines, boxes);
  for (const p of ports) p.tip = lines.some(e => p.side === 'E' ? e.toB && e.b.b === -1 && e.b.p.key === p.key : e.toA && e.a.b === -1 && e.a.p.key === p.key);
  const lg = at.get('logic');
  // 다른 클럭 사이를 건너는 신호 (CDC 후보)
  const cross = new Map(); for (const [n, a, b, sync] of md.cdc) if (domName(path, md, a) !== domName(path, md, b)) cross.set(n, sync && (cross.has(n) ? cross.get(n) : 1));
  for (const e of lines) { e.all = allNets(e); e.cdc = e.all.filter(n => cross.has(n)); }
  const res = { path, mod: modId, md, cross, all, w: W, h: H, boxes, lines, ports, gx, logic: lg ? { x: lg.x + padX, y: lg.y + padY, w: 110, h: 46 } : null };
  // 상위 배치에서 쓰는 포트 묶음에는 m(원래 포트 번호)과 y가 있어야 한다.
  return done(res);
}

/* ---------- 손으로 옮긴 배치 ---------- */
const GRID = 10, LOGIC = '\x01logic';
const snapTo = v => Math.round(v / GRID) * GRID;
const overlap = (a, b, m) => a.x < b.x + b.w + 2 * m && b.x < a.x + a.w + 2 * m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;
// 다른 블록과 겹치지 않는 가장 가까운 격자 자리
function freeSpot(it, others) {
  const X = snapTo(it.x), Y = snapTo(it.y), ok = (x, y) => !others.some(o => overlap({ x, y, w: it.w, h: it.h }, o, 2 * GRID));
  if (ok(X, Y)) return [X, Y];
  for (let r = 1; r < 2000; r++) {
    let best = null;
    const tryAt = (i, j) => { const d = i * i + j * j; if ((!best || d < best[2]) && ok(X + i * GRID, Y + j * GRID)) best = [X + i * GRID, Y + j * GRID, d]; };
    for (let t = -r; t <= r; t++) { tryAt(t, -r); tryAt(t, r); tryAt(-r, t); tryAt(r, t); }
    if (best) return best;
  }
  return [X, Y];
}
// 지금 보이는 배치를 고정값으로 적어 둔다.
const capture = L => ({ v: ++posV, b: Object.fromEntries([...L.boxes.map(b => [b.b.path, [b.x, b.y, b.w, b.h]]), ...(L.logic ? [[LOGIC, [L.logic.x, L.logic.y, L.logic.w, L.logic.h]]] : [])]), p: Object.fromEntries(L.ports.map(p => [p.side + p.key, p.y])) });

function arrange(L, P) {
  const boxes = L.boxes.map(b => ({ ...b })), logic = L.logic && { ...L.logic }, ports = L.ports.map(p => ({ ...p, y: p.side + p.key in P.p ? P.p[p.side + p.key] : p.y }));
  const known = [], fresh = [];
  for (const [o, key] of [...boxes.map(b => [b, b.b.path]), ...(logic ? [[logic, LOGIC]] : [])]) {
    const q = P.b[key];
    if (q) { o.x = q[0]; o.y = q[1]; known.push([o, q]); } else fresh.push(o);
  }
  // 고정한 뒤 펼쳐서 커진 블록은 오른쪽과 아래에 있던 것들을 그만큼 민다.
  const up = v => Math.max(0, Math.ceil(v / GRID) * GRID);
  for (const [o, q] of known) {
    const r = o.x + q[2], b = o.y + q[3], dw = up(o.w - q[2]), dh = up(o.h - q[3]);
    for (const [n] of known) if (n !== o) { if (n.x >= r) n.x += dw; if (n.y >= b) n.y += dh; }
    if (dh) for (const p of ports) if (p.y >= b) p.y += dh;
  }
  const put = known.map(k => k[0]);
  for (const o of fresh) { [o.x, o.y] = freeSpot(o, put); put.push(o); }
  for (const side of ['W', 'E']) { let y = -99; for (const p of ports.filter(p => p.side === side).sort((a, b) => a.y - b.y)) y = p.y = Math.max(p.y, y + 15); }
  const lab = Math.max(0, ...ports.filter(p => p.side === 'E' && p.lx != null).map(p => p.lw));
  const W = Math.max(L.w, ...put.map(o => o.x + o.w + 66 + lab)), H = Math.max(L.h, ...put.map(o => o.y + o.h + 30), ...ports.map(p => p.y + 22)), gw = W - L.w;
  for (const p of ports) if (p.side === 'E' && p.lx != null) {
    const x = p.lx; p.lx = Math.max(x + gw, ...put.filter(o => p.y > o.y - 10 && p.y < o.y + o.h + 10).map(o => o.x + o.w + 30)); p.dx = p.lx - x;   // 커진 블록에 외부 핀이 가리지 않게
  }

  // 양 끝이 똑같이 움직였고 다른 블록에 걸리지 않는 선은 원래 경로를 쓰고, 나머지만 다시 긋는다.
  const by = new Map(L.ports.map((p, i) => [p.key, i]));
  const ref = (q, pt) => {
    if (q.b === -1) { const i = by.get(q.p.key), p = ports[i]; return { x: p.side === 'W' ? p.lx + p.lw : p.lx, y: p.y, dx: p.dx || 0, dy: p.y - L.ports[i].y, dir: p.side === 'W' ? 1 : -1, id: '-1/' + q.p.key }; }
    const a = q.b === -2 ? L.logic : L.boxes[q.b], o = q.b === -2 ? logic : boxes[q.b], dx = o.x - a.x, dy = o.y - a.y, west = Math.abs(pt[0] - a.x) < Math.abs(pt[0] - a.x - a.w);
    return { x: west ? o.x : o.x + o.w, y: pt[1] + dy, dx, dy, dir: west ? -1 : 1, o, id: q.b + '/' + q.p.key + (o.detail ? '/' + pt[1] : '') };
  };
  const hit = pts => pts.some((p, i) => { if (!i) return false; const q = pts[i - 1], x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1]); return put.some(o => x0 < o.x + o.w - 1 && x1 > o.x + 1 && y0 < o.y + o.h - 1 && y1 > o.y + 1); });
  const lines = L.lines.map(e => ({ ...e })), todo = [], kept = [];
  for (const e of lines) {
    const a = ref(e.a, e.pts[0]), b = ref(e.b, e.pts.at(-1)), mv = ([x, y]) => [x + a.dx, y + a.dy];
    if (Math.abs(a.dx - b.dx) < .01 && Math.abs(a.dy - b.dy) < .01) { const q = e.pts.map(mv); if (!hit(q)) { e.pts = q; e.dots = e.dots.map(mv); e.bb = bounds(q); kept.push({ e, a, b }); continue; } }
    todo.push({ e, a, b });
  }
  // 옮긴 블록에서는 선이 붙는 자리를 상대 쪽 높이 순서로 다시 정한다. 높이가 맞으면 곧게 이어진다.
  for (const o of boxes) {
    if (!o.detail) continue;
    for (const dir of [-1, 1]) {
      const q = todo.flatMap(t => [t.a.o === o && t.a.dir === dir && (t.a.dx || t.a.dy) ? [t.a, t.b] : null, t.b.o === o && t.b.dir === dir && (t.b.dx || t.b.dy) ? [t.b, t.a] : null]).filter(Boolean).sort((m, n) => m[1].y - n[1].y);
      if (brief()) for (let i = 0; i < q.length; i++) { q[i][0].twins = q.filter(z => z !== q[i] && z[0].id === q[i][0].id).map(z => z[0]); for (const t of q[i][0].twins) q.splice(q.findIndex(z => z[0] === t), 1); }
      const gap = Math.min(15, (o.h - 12) / Math.max(1, q.length)), lo = o.y + 8, hi = o.y + o.h - 8;
      q.forEach(([m, n], i) => { m.y = n.y > lo && n.y < hi ? n.y : o.y + o.h * (i + 1) / (q.length + 1); if (i) m.y = Math.max(m.y, q[i - 1][0].y + gap); });
      for (let i = q.length - 1, lim = hi; i >= 0; i--) { q[i][0].y = Math.min(q[i][0].y, lim); lim = q[i][0].y - gap; }
      for (const [m] of q) for (const t of m.twins || []) t.y = m.y;
    }
  }
  if (todo.length) routeAll(todo, kept, put, W, H);
  return { ...L, w: W, h: H, boxes, logic, ports, lines, labs: null };
}
const bounds = q => [Math.min(...q.map(p => p[0])), Math.min(...q.map(p => p[1])), Math.max(...q.map(p => p[0])), Math.max(...q.map(p => p[1]))];
const tidy = q => q.filter((p, i) => { if (!i || i === q.length - 1) return true; const a = q[i - 1], b = q[i + 1]; return !(Math.abs(a[0] - p[0]) < .01 && Math.abs(p[0] - b[0]) < .01 || Math.abs(a[1] - p[1]) < .01 && Math.abs(p[1] - b[1]) < .01); });
// 장애물을 보지 않는 꺾은선. 끄는 동안의 미리보기와 시간이 모자랄 때 쓴다.
function plain(a, b) {
  const x1 = a.x + a.dir * 16, x2 = b.x + b.dir * 16, m = a.dir === b.dir ? (a.dir > 0 ? Math.max(x1, x2) : Math.min(x1, x2)) : a.dir > 0 === x1 <= x2 ? (x1 + x2) / 2 : null, my = (a.y + b.y) / 2;
  return tidy(m != null ? [[a.x, a.y], [m, a.y], [m, b.y], [b.x, b.y]] : [[a.x, a.y], [x1, a.y], [x1, my], [x2, my], [x2, b.y], [b.x, b.y]]);
}

// 블록을 피해 가는 직각 배선 (A*). 격자선은 블록과 선 끝 근처에만 둔다.
function routeAll(todo, kept, obs, W, H) {
  const X = new Set(), Y = new Set(), reach = obs.length > 60 ? 3 : 6;
  const add = (set, v, max, min) => { v = snapTo(v); if (v >= min && v <= max) set.add(v); };
  for (const o of obs) for (let i = -reach; i <= reach; i++) for (const [v, z] of [[o.x, 0], [o.x + o.w, 0], [o.y, 1], [o.y + o.h, 1]]) add(z ? Y : X, v + i * GRID, (z ? H : W) - GRID, z ? HEAD + 6 : GRID);
  const stub = q => { q.gx = (q.dir > 0 ? Math.ceil((q.x + 12) / GRID) : Math.floor((q.x - 12) / GRID)) * GRID; q.gy = q.y; };
  for (const t of todo) for (const q of [t.a, t.b]) { stub(q); X.add(q.gx); Y.add(q.gy); }
  // 같은 포트에서 나가는 선끼리는 겹쳐 가다가 갈라져도 된다.
  const uses = new Map(), ids = new Map(), trees = new Map(); for (const t of [...todo, ...kept]) for (const q of [t.a, t.b]) uses.set(q.id, (uses.get(q.id) || 0) + 1);
  const hubOf = ({ a, b }) => uses.get(a.id) > 1 ? a.id : uses.get(b.id) > 1 ? b.id : null, live = new Set(todo.map(hubOf));
  for (const t of kept) if (live.has(t.hub = hubOf(t)) && t.hub) for (const [x, y] of t.e.pts) { X.add(x); Y.add(y); }
  const xs = [...X].sort((a, b) => a - b), ys = [...Y].sort((a, b) => a - b), nx = xs.length, ny = ys.length, N = nx * ny;
  const xi = new Map(xs.map((v, i) => [v, i])), yi = new Map(ys.map((v, i) => [v, i]));
  const low = (a, v) => { let l = 0, h = a.length; while (l < h) { const m = l + h >> 1; a[m] < v ? l = m + 1 : h = m; } return l; };
  const wall = new Uint8Array(N), oh = new Int32Array(N), ov = new Int32Array(N);
  // 1: 블록 안, 2: 블록에 바싹 붙은 자리(되도록 피한다)
  for (const [mx, my, v] of [[11, 8, 2], [5, 5, 1]]) for (const o of obs) for (let j = low(ys, o.y - my); j < ny && ys[j] <= o.y + o.h + my; j++) for (let i = low(xs, o.x - mx); i < nx && xs[i] <= o.x + o.w + mx; i++) if (wall[j * nx + i] !== 1) wall[j * nx + i] = v;
  // 선이 지나는 칸을 적는다. 바로 옆 칸도 막아 두 선이 거의 붙어 가지 않게 한다.
  const put = (a, n, id) => { a[n] = a[n] && a[n] !== id ? -1 : id; };
  const mark = (pts, id) => {
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]], h = Math.abs(a[1] - b[1]) < Math.abs(a[0] - b[0]), z = h ? 0 : 1;
      const [along, across, lim] = h ? [xs, ys, nx] : [ys, xs, ny], v = a[1 - z], p0 = Math.min(a[z], b[z]), p1 = Math.max(a[z], b[z]);
      for (let r = low(across, v - 6.9); r < across.length && across[r] < v + 6.9; r++) for (let q = low(along, p0 - .01); q < lim - 1 && along[q] < p1 - .01; q++) put(h ? oh : ov, h ? r * nx + q : q * nx + r, Math.abs(across[r] - v) < .5 ? id : -1);
    }
  };
  let own = 0;
  const idOf = hub => { let id = hub && ids.get(hub); if (!id) { id = ++own; if (hub) ids.set(hub, id); } return id; };
  const from0 = (hub, a, pts) => hub === a.id ? pts : [...pts].reverse();
  for (const { e, a, hub } of kept) { mark(e.pts, idOf(hub)); if (hub) trees.set(hub, [...(trees.get(hub) || []), from0(hub, a, e.pts)]); }
  const g = new Float32Array(2 * N), from = new Int32Array(2 * N), seenAt = new Int32Array(2 * N), shut = new Int32Array(2 * N); let round = 0;
  const heapK = [], heapV = [];
  const push = (k, v) => { let i = heapK.length; heapK.push(k); heapV.push(v); while (i) { const p = i - 1 >> 1; if (heapK[p] <= k) break; heapK[i] = heapK[p]; heapV[i] = heapV[p]; i = p; } heapK[i] = k; heapV[i] = v; };
  const pop = () => {
    const top = heapV[0], k = heapK.pop(), v = heapV.pop(), n = heapK.length;
    if (n) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && heapK[c + 1] < heapK[c]) c++; if (heapK[c] >= k) break; heapK[i] = heapK[c]; heapV[i] = heapV[c]; i = c; } heapK[i] = k; heapV[i] = v; }
    return top;
  };
  const BEND = 30;
  const find = (a, b, id) => {
    const sx = xi.get(a.gx), sy = yi.get(a.gy), tx = xi.get(b.gx), ty = yi.get(b.gy), s = sy * nx + sx, t = ty * nx + tx, far = n => { const x = Math.abs(xs[n % nx] - b.gx), y = Math.abs(ys[n / nx | 0] - b.gy); return x + y + (y ? BEND : 0); };
    round++; heapK.length = heapV.length = 0;
    g[2 * s] = 0; from[2 * s] = -1; seenAt[2 * s] = round; push(far(s), 2 * s);
    while (heapK.length) {
      const u = pop(); if (shut[u] === round) continue; shut[u] = round;
      const n = u >> 1, d = u & 1, c = n % nx, r = n / nx | 0;
      if (n === t && !d) { const path = []; for (let q = u; q >= 0; q = from[q]) { const m = q >> 1; path.push([xs[m % nx], ys[m / nx | 0]]); } return path.reverse(); }
      const go = (m, nd, seg, len, own) => {
        if (n === s && !nd && Math.sign(m - n) === -a.dir || m === t && !nd && Math.sign(m - n) === b.dir) return;
        const v = 2 * m + nd, busy = own[seg], side = nd ? oh[m] || c && oh[m - 1] : ov[m] || m >= nx && ov[m - nx];
        const w = g[u] + len * (busy === id ? .5 : busy ? 7 : 1) + (busy && busy !== id ? 25 : 0) + (nd !== d ? BEND : 0) + (side && side !== id ? 9 : 0) + (wall[m] === 1 ? 400 + 20 * len : wall[m] ? 2 * len : 0);
        if (seenAt[v] !== round || w < g[v] - 1e-3) { g[v] = w; from[v] = u; seenAt[v] = round; push(w + far(m) * (busy === id ? .5 : 1), v); }
      };
      if (n === t) { const v = 2 * n; if (seenAt[v] !== round || g[u] + BEND < g[v]) { g[v] = g[u] + BEND; from[v] = u; seenAt[v] = round; push(g[v], v); } }
      if (c + 1 < nx) go(n + 1, 0, n, xs[c + 1] - xs[c], oh);
      if (c) go(n - 1, 0, n - 1, xs[c] - xs[c - 1], oh);
      if (r + 1 < ny) go(n + nx, 1, n, ys[r + 1] - ys[r], ov);
      if (r) go(n - nx, 1, n - nx, ys[r] - ys[r - 1], ov);
    }
    return null;
  };
  todo.sort((m, n) => Math.abs(m.a.x - m.b.x) + Math.abs(m.a.y - m.b.y) - Math.abs(n.a.x - n.b.x) - Math.abs(n.a.y - n.b.y));
  for (const t of todo) { t.id = idOf(hubOf(t)); for (const q of [t.a, t.b]) mark([[q.x, q.y], [q.gx, q.gy]], t.id); }   // 포트 앞자리는 미리 맡아 둔다
  const until = performance.now() + 1500;
  for (const t of todo) {
    const { e, a, b } = t, hub = hubOf(t), id = t.id;
    const q = performance.now() < until ? find(a, b, id) : null;
    let pts;
    if (!q) pts = plain(a, b);
    else {
      mark(q, id);
      const c = q.filter((p, i) => !i || p[0] !== q[i - 1][0] || p[1] !== q[i - 1][1]);
      if (c.every(p => p[1] === a.gy)) pts = Math.abs(a.y - b.y) < .01 ? [[a.x, a.y], [b.x, b.y]] : [[a.x, a.y], [(a.gx + b.gx) / 2, a.y], [(a.gx + b.gx) / 2, b.y], [b.x, b.y]];
      else {
        const z = tidy(c), n = z.length;   // 격자에 맞춘 첫 줄과 끝 줄을 포트의 실제 높이로 되돌린다
        const y0 = z[0][1], y1 = z[n - 1][1]; for (let i = 0; i < n && z[i][1] === y0; i++) z[i] = [z[i][0], a.y]; for (let i = n - 1; i > 0 && z[i][1] === y1; i--) z[i] = [z[i][0], b.y];
        pts = tidy([[a.x, a.y], ...z, [b.x, b.y]]);
      }
    }
    e.pts = pts; e.bb = bounds(pts); e.dots = [];
    if (hub) { const p = from0(hub, a, pts), t = trees.get(hub) || []; const d = t.map(o => split2(o, p)).filter(Boolean).sort((m, n) => n[2] - m[2])[0]; if (d) e.dots = [[d[0], d[1]]]; t.push(p); trees.set(hub, t); }
  }
}
// 같은 점에서 시작한 두 꺾은선이 갈라지는 점
function split2(p, q) {
  let len = 0;
  for (let i = 1; i < Math.min(p.length, q.length); i++) {
    const [a, b, c] = [p[i - 1], p[i], q[i]], u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - a[0], c[1] - a[1]];
    if (Math.abs(u[0] * v[1] - u[1] * v[0]) > .5 || u[0] * v[0] + u[1] * v[1] <= 0) return len > 1 ? [...a, len] : null;
    const lu = Math.abs(u[0]) + Math.abs(u[1]), lv = Math.abs(v[0]) + Math.abs(v[1]);
    if (Math.abs(lu - lv) > .5) return [...(lu < lv ? b : c), len + Math.min(lu, lv)];
    len += lu;
  }
  return null;
}

/* ---------- 화면 상태 ---------- */
const cv = $('cv'), screen2d = cv.getContext('2d', { alpha: false }); let ctx = screen2d, exporting = false;
let V = { x: 0, y: 0, k: 1 }, root = null, sel = null, hl = null, hits = [], dirty = false, hover = null;
const draw = () => { if (!dirty) { dirty = true; requestAnimationFrame(() => { dirty = false; paint(); }); } };
const smooth = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
const lerp = (a, b, t) => a + (b - a) * t;
// 학술 논문 도면처럼 흰 바탕에 검은 선. 색은 선택, 경고, 색 메뉴에서만 쓴다.
const LIGHT = { bg: '#ffffff', box: '#ffffff', boxS: '#000000', black: '#e4e4e4', text: '#000000', dim: '#4a4a4a', wire: '#3c3c3c', bus: '#3c3c3c', clk: '#8a4b00', rst: '#8a1f3c', acc: '#1f4fd8', crit: '#c62828', ff: '#000000', cont: ['#ffffff', '#f1f1f1'] };
const DARK = { bg: '#101010', box: '#1c1c1c', boxS: '#e8e8e8', black: '#3a3a3a', text: '#f2f2f2', dim: '#b8b8b8', wire: '#e0e0e0', bus: '#e0e0e0', clk: '#e7a14a', rst: '#ee8aa5', acc: '#7da6ff', crit: '#ff7b7b', ff: '#f2f2f2', cont: ['#101010', '#1a1a1a'] };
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
// 인스턴스 이름 줄. 좁으면 덮어쓴 파라미터부터 빼고, 모듈 이름과 다를 바 없으면 생략하고, 아니면 구분되는 뒷부분을 남긴다.
function subText(b, mod, pv, maxW, px) {
  const n = (b.stack ? `×${b.stack}  ` : '') + b.name, all = pv ? `${n} (${pv})` : n;
  if (textW(all, px) <= maxW) return { t: all };
  if (textW(n, px) <= maxW) return pv && textW(n + ' (', px) < maxW * .6 ? fitText(all, maxW, px, px) : { t: n };
  if (b.stack || b.name.replace(/^u_?/i, '').toLowerCase() === mod.toLowerCase()) return b.stack ? fitText(n, maxW, px, px) : null;
  const keep = Math.floor(n.length * maxW / textW(n, px)) - 1;
  return keep < 3 ? null : { t: '…' + n.slice(-keep) };
}
function label(t, x, y, px, color, align = 'left', bold = false, alpha = 1, italic = false) {
  if (alpha <= 0.02) return;
  ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.font = `${italic ? 'italic ' : ''}${bold ? '600 ' : ''}${Math.min(px, BIG)}px ${FONT}`;
  if (px <= BIG) ctx.fillText(t, x, exporting ? y : Math.round(y * PX) / PX);
  else if (y > -px && y < VH + px) { ctx.save(); ctx.translate(x, y); ctx.scale(px / BIG, px / BIG); ctx.fillText(t, 0, 0); ctx.restore(); }
  ctx.globalAlpha = 1;
}

let VW = 0, VH = 0, PX = 1;
// 선 두께를 실제 픽셀의 정수배로, 위치를 픽셀 경계로 맞춘다.
const pen = w => exporting ? w : Math.max(1, Math.round(w * PX)) / PX;
const sn = (v, w) => { if (exporting) return v; const o = Math.round(w * PX) % 2 / 2; return (Math.round(v * PX - o) + o) / PX; };
function paint() {
  // 화면 배율이 125%처럼 어중간하면 캔버스가 픽셀 중간에 걸려 전체가 흐려진다. 실제 픽셀에 정확히 맞춘다.
  const dpr = PX = devicePixelRatio || 1, r = $('stage').getBoundingClientRect(), L = Math.ceil(r.left * dpr - .01), T = Math.ceil(r.top * dpr - .01);
  const W = Math.max(1, Math.floor(r.right * dpr + .01) - L), H = Math.max(1, Math.floor(r.bottom * dpr + .01) - T), css = `left:${L / dpr - r.left}px;top:${T / dpr - r.top}px;width:${W / dpr}px;height:${H / dpr}px`;
  if (cv.dataset.css !== css) { cv.dataset.css = css; cv.style.left = L / dpr - r.left + 'px'; cv.style.top = T / dpr - r.top + 'px'; cv.style.width = W / dpr + 'px'; cv.style.height = H / dpr + 'px'; }
  VW = W / dpr; VH = H / dpr;
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, VW, VH);
  hits = [];
  if (root) container(root, V.x, V.y, 0, { path: root.path, name: root.path, mod: root.mod });
}
// 크게 확대하면 화면 밖 좌표가 아주 커져 캔버스의 정밀도를 넘는다. 가로세로 선뿐이라 화면 밖에서 잘라도 그림은 같다.
const cx = v => Math.max(-9999, Math.min(VW + 9999, v)), cy = v => Math.max(-9999, Math.min(VH + 9999, v));
const box = (x, y, w, h) => { const l = ctx.lineWidth, a = sn(cx(x), l), b = sn(cy(y), l); return [a, b, sn(cx(x + w), l) - a, sn(cy(y + h), l) - b]; };
const G = () => Math.max(1, V.k);        // 1배보다 확대하면 여백도 글자와 같은 비율로 커진다
const seen = (x, y, w, h) => x < VW && y < VH && x + w > 0 && y + h > 0;

function toggleButton(x, y, s, plus, act) {
  if (exporting) return;
  ctx.fillStyle = C.bg; ctx.strokeStyle = C.boxS; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x, y, s / 2, 0, 7); ctx.fill(); ctx.stroke();
  ctx.lineWidth = 1.4; ctx.beginPath();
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
  hits.push({ x, y: y - 8 * V.k, w, h: 16 * V.k, cursor: 'pointer', tip: p.closed ? 'Click to expand this port group' : 'Click to collapse this port group', act: () => toggle(S.groups, path + SEP + SEP + p.group, path) });
}

// 선과 테두리, 화살촉은 확대 배율과 상관없이 화면에서 늘 같은 굵기다.
const lineW = bus => pen(bus ? 1.6 : .9);
// 선의 마지막 점에 붙일 화살촉. 선이 화살촉을 뚫고 나오지 않도록 q의 끝점을 화살촉 뒤쪽으로 당긴다.
function arrow(q, lw, inset) {
  const [ax, ay] = q.at(-2), [bx, by] = q.at(-1), dx = Math.sign(bx - ax), dy = dx ? 0 : Math.sign(by - ay);
  const X = bx - dx * inset, Y = by - dy * inset, room = Math.abs(bx - ax) + Math.abs(by - ay) - inset;
  const len = Math.min((8 + lw * 2.2) * Math.min(1, Math.max(.45, V.k)), Math.max(3, room * .85)), half = Math.max(len * .36, lw * 1.2);
  q[q.length - 1] = [X - dx * len * .8, Y - dy * len * .8];
  return [X, Y, dx, dy, len, half];
}
function head([X, Y, dx, dy, len, half]) {
  if (!seen(X - len, Y - len, 2 * len, 2 * len)) return;
  // 뒤쪽이 살짝 파인 논문 도면식 화살촉
  const at = (l, h) => [X - dx * l - dy * h, Y - dy * l - dx * h];
  ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(...at(len, half)); ctx.lineTo(...at(len * .8, 0)); ctx.lineTo(...at(len, -half)); ctx.fill();
}
// 버스 비트 수를 적을 자리. 블록, 다른 선, 다른 라벨과 겹치지 않는 곳을 고르고 없으면 적지 않는다.
function busLabels(L, z) {   // z: 축소했을 때 글자가 선보다 상대적으로 커지는 비율
  const segs = [], put = [], many = L.lines.length > 400;
  L.lines.forEach((e, n) => { for (let i = 1; i < e.pts.length; i++) { const [a, b] = e.pts[i - 1], [c, d] = e.pts[i]; segs.push([Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d), n]); } });
  const cross = (r, q, m) => r[0] < q[2] + m && r[2] > q[0] - m && r[1] < q[3] + m && r[3] > q[1] - m;
  const boxes = L.boxes.map(b => [b.x, b.y, b.x + b.w, b.y + b.h]);
  const out = [];
  // 화살촉 자리는 비워 둔다.
  for (const e of L.lines) for (const [on, p, q] of [[e.toB, e.pts.at(-1), e.pts.at(-2)], [e.toA, e.pts[0], e.pts[1]]]) if (on) { const x = p[0] - Math.sign(p[0] - q[0]) * 13; put.push([Math.min(x, p[0]), p[1] - 4, Math.max(x, p[0]), p[1] + 4]); }
  L.lines.forEach((e, n) => {
    if (e.bits < 2 || brief() && (!O.proto || !e.proto || e.proto.soft || e.a.b === -1 || e.b.b === -1)) return;
    const mates = brief() ? L.lines.map(o => o.ka === e.ka || o.kb === e.kb) : [];
    if (mates.some((v, i) => v && i < n)) return;   // 한 줄기에는 이름을 한 번만
    const name = O.proto && e.proto && !e.proto.soft && protoName(e.proto), bits = full(e.bits);
    const mine = segs.filter(q => q[4] === n && q[2] - q[0] + q[3] - q[1] > 22).sort((p, q) => (q[2] - q[0]) - (p[2] - p[0]) || (q[3] - q[1]) - (p[3] - p[1]));
    for (const t of brief() ? [name] : name ? [name + ' ' + bits, name, bits] : [bits]) for (const q of mine) for (const f of [.5, .35, .65, .2, .8]) {
      const tw = textW(t, 10) * z, side = q[2] - q[0] < 1, x = lerp(q[0], q[2], f), y = lerp(q[1], q[3], f);
      if (!side && tw + 16 > q[2] - q[0]) continue;
      const slash = brief() ? [x, y, x, y] : [x - 3, y - 5, x + 3, y + 5], text = brief() && !side ? [x - tw / 2, y - 3 - 10 * z, x + tw / 2, y - 3] : side ? [x + 6, y - 5 * z, x + 8 + tw, y + 5 * z] : [x + 4, y - 2 - 10 * z, x + 6 + tw, y - 2];
      const hit = r => boxes.some(b => cross(r, b, 1)) || put.some(b => cross(r, b, 2));
      if (hit(slash) || hit(text) || !many && segs.some(o => o[4] !== n && !mates[o[4]] && (cross(slash, o, 0) || cross(text, o, 0)))) continue;
      put.push(slash, text); out.push({ x, y, t, side, n });
      return;
    }
  });
  return out;
}
// 블록을 끄는 동안 맞춰질 격자를 점으로 보여준다.
function dots(x, y, w, h) {
  let s = GRID * V.k; while (s < 9) s *= 2;
  ctx.fillStyle = C.dim; ctx.globalAlpha = .45;
  for (let a = x + Math.ceil(Math.max(0, -x) / s) * s; a < Math.min(VW, x + w); a += s) for (let b = y + Math.ceil(Math.max(0, -y) / s) * s; b < Math.min(VH, y + h); b += s) ctx.fillRect(a - .6, b - .6, 1.2, 1.2);
  ctx.globalAlpha = 1;
}
function container(L, x, y, depth, info) {
  const k = V.k, w = L.w * k, h = L.h * k;
  if (!seen(x, y, w, h)) return;
  if (w < 150 && depth) return solid({ b: info, w: L.w, h: L.h, ports: [], inner: L }, x, y);
  const m = D.modules[L.mod], on = sel && sel.path === L.path;
  const back = O.color === 'type' && depth && m.ty ? pale(KIND()[m.ty]) : C.cont[depth % 2], g = G();
  ctx.lineWidth = pen(on ? 2.5 : depth ? 1 : 2); ctx.fillStyle = back; ctx.fillRect(...box(x, y, w, h));
  ctx.strokeStyle = on ? C.acc : C.boxS; ctx.strokeRect(...box(x, y, w, h));
  hits.push({ x, y, w, h, node: { path: L.path, mod: L.mod }, bg: true });

  if (drag && drag.mv && drag.mv.L === L) dots(x, y, w, h);
  const pa = smooth(4.5, 8.5, 10 * k), net = hl && hl.get(L.path);
  const strong = [];
  const mine = q => sel && q.b >= 0 && L.boxes[q.b].b.path === sel.path;
  // 마우스를 올린 블록이나 선에 이어진 것만 진하게 남긴다.
  const near = e => hover && (hover === e || hover.L === L && (e.a.b === hover.i || e.b.b === hover.i)), dimmed = !drag && L.lines.some(near);
  const wire = (e, lit) => {
    const cdc = O.color === 'clk' && e.cdc.length;
    const col = lit ? C.acc : cdc ? C.crit : e.role === 'c' ? C.clk : e.role === 'r' ? C.rst : e.bits > 1 ? C.bus : C.wire;
    ctx.strokeStyle = col; ctx.globalAlpha = lit ? 1 : hl || dimmed ? .2 : 1;
    const lw = pen((e.bits > 1 ? 1.6 : .9) + (lit ? .9 : 0)), inset = O.simple ? 0 : 2 * k * pa, q = e.pts.map(([a, b]) => [sn(x + a * k, lw), sn(y + b * k, lw)]);
    ctx.lineWidth = lw;
    const heads = [];
    if (k > .25) { if (e.toB && e.b.b !== -1) heads.push(arrow(q, lw, inset)); if (e.toA && e.a.b !== -1) { q.reverse(); heads.push(arrow(q, lw, inset)); } }
    if (cdc) ctx.setLineDash([7, 4]);
    ctx.beginPath(); q.forEach(([a, b], i) => i ? ctx.lineTo(cx(a), cy(b)) : ctx.moveTo(cx(a), cy(b))); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; heads.forEach(head);
    if (k > .4) for (const [a, b] of e.dots) if (seen(x + a * k - 9, y + b * k - 9, 18, 18)) { ctx.beginPath(); ctx.arc(sn(x + a * k, lw), sn(y + b * k, lw), lw * .7 + 1.4, 0, 7); ctx.fill(); }
    ctx.globalAlpha = 1;
  };
  for (const e of L.lines) {
    const [a, b, c, d] = e.bb;
    if (!seen(x + a * k - 3, y + b * k - 3, (c - a) * k + 6, (d - b) * k + 6)) continue;
    if (net ? e.all.some(n => net.has(n)) : mine(e.a) || mine(e.b) || !drag && near(e)) strong.push(e); else wire(e, false);
    hits.push({ edge: e, x: x + a * k - 5, y: y + b * k - 5, w: (c - a) * k + 10, h: (d - b) * k + 10, ox: x, oy: y, L });
  }
  strong.forEach(e => wire(e, true));
  // 경계 포트: 테두리에서 안쪽 이름표까지 잇는다.
  for (const p of L.ports) {
    const west = p.side === 'W', bx = west ? x : x + w, py = y + p.y * k;
    if (py < -20 * g || py > VH + 20 * g) continue;
    if (p.lx != null) {
      const ex = x + (west ? p.lx + p.lw : p.lx) * k;
      const lit = net && p.m.some(i => net.has(L.md.ports[i].net));
      ctx.strokeStyle = lit ? C.acc : p.role === 'c' ? C.clk : p.role === 'r' ? C.rst : p.w > 1 ? C.bus : C.wire;
      ctx.globalAlpha = lit ? 1 : hl || dimmed ? .2 : 1; ctx.lineWidth = pen((p.w > 1 || p.bundle && !p.pin ? 1.6 : .9) + (lit ? .9 : 0));
      const Y = sn(py, ctx.lineWidth), q = [[ex, Y], [bx, Y]], hd = p.tip && k > .25 && arrow(q, ctx.lineWidth, 0);
      ctx.beginPath(); ctx.moveTo(cx(q[0][0]), cy(q[0][1])); ctx.lineTo(cx(q[1][0]), cy(q[1][1])); ctx.stroke();
      if (hd) { ctx.fillStyle = ctx.strokeStyle; head(hd); }
      ctx.globalAlpha = 1;
    }
    if (!p.bundle) portMark(p, bx, py, west, pa);
    if (p.pin) { const z = 3.5 * Math.min(1, Math.max(.6, k)) * g; ctx.fillStyle = C.bg; ctx.strokeStyle = C.boxS; ctx.lineWidth = pen(1); ctx.fillRect(...box(bx - z, py - z, 2 * z, 2 * z)); ctx.strokeRect(...box(bx - z, py - z, 2 * z, 2 * z)); }
    const off = p.pin ? Math.max(8 * k, 9 * g) : 8 * k, tx = west ? x + (p.lx != null ? (p.lx + 6) * k : off) : p.lx != null ? x + (p.lx + p.lw - 6) * k : bx - off, tpx = p.bundle && !exporting ? Math.max(10 * k, 11) : 10 * k, pl = p.bundle ? +(k > .45) : pa, tw = textW(portText(p), tpx);
    if (pl > .02 && tw) { ctx.globalAlpha = Math.min(1, pl * 6); ctx.fillStyle = back; ctx.fillRect(west ? tx - 3 : tx - tw - 3, py - tpx * .6, tw + 6, tpx * 1.2); ctx.globalAlpha = 1; }
    label(portText(p), tx, py, tpx, p.closed ? C.acc : p.nc && !p.pin ? C.dim : C.text, west ? 'left' : 'right', false, pl);
    if (p.pin && pl) hits.push({ x: west ? bx - 5 : tx - tw, y: py - 8, w: tw + Math.abs(tx - bx) + 5, h: 16, tip: p.m.slice(0, 14).map(i => { const q = L.md.ports[i]; return `${{ i: 'in', o: 'out', b: 'inout', f: 'interface' }[q.d] || ''} ${q.n}${q.w > 1 ? ` [${q.w - 1}:0]` : ''}`; }).join('\n') + (p.m.length > 14 ? `\n+${p.m.length - 14} more` : '') });
    groupHit(p, L.path, west ? tx : tx - tw, py, tw);
  }
  if (L.logic) {
    const g = L.logic; ctx.fillStyle = C.black; ctx.strokeStyle = C.boxS; ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]);
    ctx.fillRect(x + g.x * k, y + g.y * k, g.w * k, g.h * k); ctx.strokeRect(x + g.x * k, y + g.y * k, g.w * k, g.h * k); ctx.setLineDash([]);
    label('Logic', x + (g.x + g.w / 2) * k, y + (g.y + g.h / 2) * k, 12 * k, C.dim, 'center', false, smooth(5, 8, 12 * k));
  }
  for (const b of L.boxes) {
    const bx = x + b.x * k, by = y + b.y * k;
    if (b.inner) container(b.inner, bx, by, depth + 1, b.b); else solid(b, bx, by);
  }
  // 버스 폭 라벨
  const la = k > .62 ? 1 : 0, lp = exporting ? 10 * k : Math.max(10 * k, 10.5);
  const z = Math.max(1, Math.ceil(lp / k / 10 * 5 - .01) / 5);
  if (la && (!L.labs || L.labZ !== z)) { L.labs = busLabels(L, z); L.labZ = z; }
  if (la) for (const { x: lx, y: ly, t, side } of L.labs) {
    // 논문 도면의 버스 표기: 선을 가로지르는 사선과 그 옆의 비트 수
    const px = x + lx * k, py = y + ly * k;
    if (!seen(px - 60 * g, py - 20 * g, 120 * g, 40 * g)) continue;
    if (brief()) { label(t, px + (side ? 6 : 0) * k, py - (side ? 0 : 3 * k + lp * .5), lp, C.text, side ? 'left' : 'center', false, la); continue; }
    ctx.globalAlpha = la; ctx.strokeStyle = C.wire; ctx.lineWidth = pen(1);
    ctx.beginPath(); ctx.moveTo(px - 3 * k, py + 5 * k); ctx.lineTo(px + 3 * k, py - 5 * k); ctx.stroke(); ctx.globalAlpha = 1;
    label(t, px + (side ? 7 : 5) * k, py - (side ? 0 : 2 * k + lp * .5), lp, C.text, 'left', false, la);
  }
  // 제목: 화면에서 너무 작아지지 않게 하고, 위쪽이 화면 밖이면 따라 내려온다.
  const pin = y < depth * 27 && y + h > depth * 27, tp = fitText(m.n + (depth ? '   ' + info.name : ''), pin ? Math.min(w, VW) - 46 : w - 46 * g, pin ? 14 : Math.max(11, 15 * k), 9, true);
  if (tp) {
    const u = pin ? 1 : g, hh = pin ? Math.min(27, h) : Math.max(HEAD * k, tp.px + 8), ty = pin ? Math.min(Math.max(y, depth * 27), y + h - hh) : y, tw = textW(tp.t, tp.px, true);
    const tx = Math.max(x, Math.min(0, x + w - tw - 50 * u));
    ctx.globalAlpha = .93; ctx.fillStyle = back; ctx.fillRect(...box(tx + 2 * u, ty + 2 * u, Math.min(w - 4 * u, tw + 48 * u), hh - 3 * u)); ctx.globalAlpha = 1;
    label(tp.t, tx + 12 * u, ty + hh / 2, tp.px, C.text, 'left', true);
    if (depth) hits.push({ x: tx, y: ty, w: Math.min(w, tw + 48 * u), h: hh, node: { path: L.path, mod: L.mod }, bg: true, grip: true, tip: 'Drag to move, double-click to open the source' });
    if (L.all && !exporting) {
      const t = `Showing ${L.boxes.length} of ${L.all}. Show all`, px = pin ? 13 : Math.max(11, 12 * k), fx = tx + tw + (depth ? 48 : 24) * u, fw = textW(t, px);
      if (fx + fw + 8 < x + w) { ctx.fillStyle = back; ctx.fillRect(...box(fx - 4, ty + 2 * u, fw + 8, hh - 3 * u)); label(t, fx, ty + hh / 2, px, C.acc, 'left', false); hits.push({ x: fx - 4, y: ty, w: fw + 8, h: hh, act: () => focusOn(L.path, null), cursor: 'pointer' }); }
    }
    if (depth) toggleButton(tx + tw + 28 * u, ty + hh / 2, pin ? 16 : Math.max(13, 16 * k), false, () => toggle(S.open, L.path, L.path));
  }
}

// 블록 색은 종류만 나타낸다. 색이 없는 블록은 일반 로직이다.
const KIND = () => O.dark ? { fsm: '#24405f', fifo: '#5a4120', mem: '#2c4a24' } : { fsm: '#cfe0f3', fifo: '#fbe3bf', mem: '#d5e8cb' };
const TAG = { fsm: 'FSM', fifo: 'FIFO', mem: 'MEM' };
const pale = c => { const h = (t, i) => parseInt(t.slice(i, i + 2), 16); return '#' + [1, 3, 5].map(i => Math.round(lerp(h(C.bg, i), h(c, i), .35)).toString(16).padStart(2, '0')).join(''); };
const inside = m => { const h = [...(m.has || [0, 0, 0])]; if (m.ty === 'fifo') h[1]--; if (m.ty === 'mem') h[2]--; return h.map((n, i) => n > 0 && !(m.ty === 'fsm' && i === 0) ? `${fmt(n)} ${['FSM', 'FIFO', 'MEM'][i]}` : '').filter(Boolean).join(', '); };

function solid(o, x, y) {
  const k = V.k, w = o.w * k, h = o.h * k, b = o.b;
  if (!seen(x - 8 * G(), y - 8 * G(), w + 24 * G(), h + 24 * G())) return;
  const m = D.modules[b.mod], on = sel && sel.path === b.path, black = m.k === 'b';
  const frame = (dx, dy) => { const q = box(x + dx, y + dy, w, h); ctx.fillRect(...q); ctx.strokeRect(...q); }, g = G();
  const heat = O.color === 'ff' && heatFill(ffOf(b)), ink = heat ? heat.ink : C.text, dim = heat ? heat.ink : C.dim, link = heat ? heat.ink : C.acc;
  ctx.fillStyle = heat ? heat.fill : O.color === 'type' && m.ty ? KIND()[m.ty] : black ? C.black : C.box; ctx.strokeStyle = on ? C.acc : C.boxS; ctx.lineWidth = pen(on ? 2.5 : 1);
  if (black) ctx.setLineDash([5, 3]);
  if (b.stack) { const d = Math.max(5 * k, Math.min(5, 5 * k + 1)); frame(d * 2, d * 2); frame(d, d); }
  frame(0, 0); ctx.setLineDash([]);
  hits.push({ x, y, w, h, node: b });
  if (DOM[O.color]) {
    // 왼쪽 띠: 클럭이나 리셋 도메인별 FF 비율
    const dm = domainMix(b, O.color), sum = dm.reduce((s, d) => s + d[1], 0), bw = Math.max(3, 4.5 * k); let yy = y + 1;
    if (sum) { ctx.globalAlpha = .13; ctx.fillStyle = domColor((dm.find(d => d[0] !== NORST) || dm[0])[0]); ctx.fillRect(...box(x + 1, y + 1, w - 2, h - 2)); ctx.globalAlpha = 1; }
    for (const [n, v] of dm) { const hh = (h - 2) * v / sum; ctx.fillStyle = domColor(n); ctx.fillRect(...box(x + 1, yy, bw, Math.max(1, hh - (hh > 6 ? 1 : 0)))); yy += hh; }
  }
  const pa = o.ports.length ? smooth(4.5, 8.5, 10 * k) : 0, pf = 5.5 * k * (o.pf || 1);
  if (o.detail) {
    // 간단히 보기: 충분히 확대했을 때만 포트 이름이 서서히 나타난다.
    const da = exporting ? 0 : smooth(6.5, 8.5, pf) * (brief() ? smooth(2, 2.5, k) : 1);
    if (da > .02) for (const p of o.detail) {
      const west = p.side === 'W', px = west ? x + 5 * k : x + w - 5 * k, py = y + p.y * k;
      label(portText(p), px, py, pf, p.closed ? link : ink, west ? 'left' : 'right', false, da);
      if (p.group && da > .5) hits.push({ x: west ? px : px - w / 2, y: py - pf * .75, w: w / 2 - 5 * k, h: pf * 1.5, cursor: 'pointer', act: () => toggle(S.groups, b.path + SEP + SEP + p.group, b.path) });
    }
  } else if (!o.inner) for (const p of o.ports) {
    const west = p.side === 'W', px = west ? x : x + w, py = y + p.y * k;
    portMark(p, px, py, west, pa);
    label(portText(p), west ? px + 8 * k : px - 8 * k, py, 10 * k, p.closed ? link : p.nc ? dim : ink, west ? 'left' : 'right', false, pa);
    groupHit(p, b.path, west ? px : px - w / 2, py, w / 2);
  }
  let btn = (D.modules[b.mod].kids.length > 0 || b.stack) && w > 64 && h > 26, bs = Math.max(13, 15 * k);
  // 모듈명과 인스턴스명은 블록 가운데에 두고, 포트 이름이 나타나면 위쪽 머리글 자리로 올라간다.
  // 축소해도 글자는 읽을 수 있는 크기를 지키고, 자리가 모자라면 덜 중요한 것부터 뺀다.
  const lift = o.detail ? (exporting ? 0 : brief() ? smooth(1.7, 2.3, k) : smooth(5, 6.5, pf)) : o.inner ? 0 : smooth(3.2, 5.5, 10 * k), least = v => exporting ? 0 : v;
  let T = o.title || [m.n], px = Math.max((o.detail ? lerp(17, 14, lift) : 14) * k, least(14));
  const room = w - 10 * g - (btn && !exporting ? (bs * 2 + 8 * g) * lift : 0), wide = () => Math.max(...T.map(t => textW(t, px, true)));
  if (T.length > 1 && (h < px * 2.6 || textW(m.n, px, true) < room * (1 - lift))) T = [m.n];
  if (wide() > room) px = Math.max(least(8), px * room / wide());
  if (T.length > 1 && (wide() > room || h < px * 2.4)) { T = [T[1]]; px = Math.min(Math.max(17 * k, least(12)), Math.max(least(8), px * room / wide())); }   // 좁으면 구분되는 뒷부분만
  if (T.length === 1 && wide() > room) { const f = fitText(T[0], room, px, px, true); T = f && w > 24 ? [f.t] : []; }
  px = Math.min(px, (h - 4) / (T.length * 1.12 || 1));
  if (px < 6 || wide() > w) T = [];
  if (T.length && !o.inner) {
    const n = T.length, nh = n * px * 1.12, fp = Math.max(10 * k, least(11)), sp = Math.max(11 * k, least(11)), ip = Math.max(9.5 * k, least(10.5)), foot = m.tff || m.ti || black;
    const over = b.insts && b.insts[0].o, pv = over && over.map(q => `${q}=${(m.p.find(z => z[0] === q) || [0, '?'])[1]}`).join(', ');
    // 윗줄에는 종류 표시와 + 단추가 놓인다. 이름이 단추에 걸리면 그 아래로 내리고, 그럴 자리도 없으면 단추를 뺀다.
    const clash = btn && lift < 1 && w - textW(T[0], px, true) < 2 * bs + 10 * g, row = clash ? bs + 5 * g : 0;
    if (clash && h - row < nh) btn = false;
    let left = h - nh - 6 * k - (btn ? row : 0);
    const rich = !brief() || k > 1.6;   // 확대하면 자세한 글자가 나타난다
    const sub = left > sp * 1.3 && (rich || o.same || b.stack) && subText(b, m.n, pv, w - Math.max(12 * k, 10 * g), sp); if (sub) left -= sp * 1.3;
    const low = foot && rich && left > fp * 1.5; if (low) left -= fp * 1.5;
    const text = inside(m), has = text && rich && lift < .2 && left > ip * 1.4 && fitText(text, w - Math.max(12 * k, 10 * g), ip, ip); if (has) left -= ip * 1.4;
    const tag = m.ty && rich && Math.max(9 * k, least(10)), tw = tag && textW(TAG[m.ty], tag, true);
    const block = nh + (sub ? sp * 1.3 : 0) + (has ? ip * 1.4 : 0); let top = y + (h - (low ? fp * 1.3 : 0) - block) / 2;
    const head = tag && lift < .5 && (row && btn || left > tag * 1.2);   // 종류 표시가 들어갈 윗줄
    if (head) top = Math.max(top, Math.min(y + tag * 1.5, y + h - (low ? fp * 1.5 : 0) - block));
    if (clash && btn) top = Math.max(top, y + row);
    T.forEach((t, i) => label(t, x + w / 2, lerp(top + (i + .55) * px * 1.12, y + (12 + i * 14.5) * k, lift), px, ink, 'center', true));
    if (sub) label(sub.t, x + w / 2, lerp(top + nh + sp * .7, y + (12 + n * 14.5) * k, lift), sp, dim, 'center', false, 1, true);
    if (has) label(has.t, x + w / 2, top + nh + (sub ? sp * 1.3 : 0) + ip * .75, ip, dim, 'center');
    if (tag && (head || lift > .5)) {
      label(TAG[m.ty], x + 6 * k + (DOM[O.color] ? 3 * g : 0), y + tag * .8 + 1.5 * k, tag, m.ty === 'fsm' ? link : ink, 'left', true);
      if (m.ty === 'fsm') hits.push({ x: x + 2 * k, y, w: tw + 8 * k, h: tag * 1.6, cursor: 'pointer', tip: 'Show the state diagram', act: () => fsmDialog(b.mod) });
    }
    if (low) {
      const fy = y + h - fp * .85, bad = badFiles.has(m.file), l = m.tff ? `FF ${fmt(ffOf(b))}b` : '', q = black ? 'Undefined' : bad ? 'Syntax error' : m.ti ? `${fmt(m.ti)} inst.` : '', lw = l ? textW(l, fp) + 8 * k : 0;
      if (l) label(l, x + 7 * k + (DOM[O.color] ? 4 * g : 0), fy, fp, heat ? ink : C.ff);
      if (q && lw + textW(q, fp) + 14 * k < w) label(q, x + w - 7 * k, fy, fp, bad && !black && !heat ? C.crit : dim, 'right');
    }
  } else T.forEach((t, i) => label(t, x + w / 2, y + h / 2 + (i - (T.length - 1) / 2) * px * 1.12, px, ink, 'center', true));
  if (btn) toggleButton(x + w - bs / 2 - 4 * g, y + bs / 2 + 4 * g, bs, !o.inner, () => b.stack ? toggle(S.unstacked, b.path, b.path.slice(0, b.path.lastIndexOf(SEP))) : toggle(S.open, b.path, b.path));
}

/* ---------- 조작 ---------- */
let busyN = 0;
const busy = async (msg, f) => {
  busyN++; const t = setTimeout(() => { $('busy').textContent = msg; $('busy').hidden = false; }, 150);
  try { return await f(); } catch (e) { console.error(e); $('busy').textContent = 'Error: ' + e.message; $('busy').hidden = false; setTimeout(() => $('busy').hidden = true, 6000); }
  finally { clearTimeout(t); if (--busyN === 0 && !$('busy').textContent.startsWith('Error')) $('busy').hidden = true; }
};
let seq = 0;
async function relayout() {
  const my = ++seq; await rankDomains();
  const L = await layout(D.tops[topIdx].n, D.tops[topIdx].m);
  if (my === seq) { root = L; afterLayout(); if (hl) hl = trace(hl.from.path, hl.from.nets); draw(); }
  return my === seq;
}
// 경로의 절대 좌표
function locate(path) {
  let L = root, x = 0, y = 0, d = 0;   // d: 위에 고정되는 상위 제목의 수
  if (!L) return null;
  if (path === L.path) return { x, y, w: L.w, h: L.h };
  for (;;) {
    const b = L.boxes.find(b => path === b.b.path || path.startsWith(b.b.path + SEP));
    if (!b) return null;
    x += b.x; y += b.y; d++;
    if (b.b.path === path) return { x, y, w: b.w, h: b.h, d };
    if (!b.inner) return null;
    L = b.inner;
  }
}
const focusOn = (path, block) => busy('Laying out…', async () => {
  block ? S.focus.set(path, block) : S.focus.delete(path);
  if (!await relayout()) return;
  zoomTo(locate(path)); draw(); syncTree(); if (sel) select(sel);
});
const toggle = (set, key, anchor) => busy('Laying out…', async () => {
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
  paint();   // 범례나 옆 패널이 막 바뀌었을 수 있으니 화면 크기를 다시 잰다
  const top = (r.d || 0) * 27, k = Math.min(max, VW / (r.w + 60), (VH - top) / (r.h + 40)), to = { k, x: VW / 2 - (r.x + r.w / 2) * k, y: top + (VH - top) / 2 - (r.y + r.h / 2) * k }, from = { ...V }, t0 = performance.now(), id = ++anim;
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
    const L = (cache.get(p) || {}).layout; if (!L) continue;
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
let drag = null, space = false;
// 잡은 자리에 있는 옮길 수 있는 블록. 화면을 거의 채운 블록은 화면 이동으로 남겨 둔다.
function grabAt(x, y) {
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i]; if (!h.node || x < h.x || y < h.y || x > h.x + h.w || y > h.y + h.h) continue;
    if (h.node.path === root.path || h.bg && !h.grip || !h.grip && (h.w > VW * .8 || h.h > VH * .8)) return null;
    let L = root; for (;;) { if (L.all) return null; const b = L.boxes.find(b => h.node.path === b.b.path || h.node.path.startsWith(b.b.path + SEP)); if (!b) return null; if (b.b.path === h.node.path) return { L, b }; if (!b.inner) return null; L = b.inner; }
  }
  return null;
}
function startMove({ L, b }) {
  const i = L.boxes.indexOf(b), own = L.lines.filter(e => e.a.b === i || e.b.b === i), labs = L.labs;
  if (labs) L.labs = labs.filter(l => !own.includes(L.lines[l.n]));
  return { L, b, i, x: b.x, y: b.y, labs, own: own.map(e => [e, e.pts, e.bb, e.dots]) };
}
function moveTo(m, x, y) {
  const { b, i } = m; if (b.x === x && b.y === y) return;
  b.x = x; b.y = y;
  for (const [e, pts] of m.own) {
    const end = (q, p) => { const o = q.b === i, dx = o ? x - m.x : 0, dy = o ? y - m.y : 0, k = q.b === -2 ? m.L.logic : m.L.boxes[q.b]; return { x: p[0] + dx, y: p[1] + dy, dir: k ? (Math.abs(p[0] + dx - k.x) < 1 ? -1 : 1) : q.p.side === 'W' ? 1 : -1 }; };
    e.pts = plain(end(e.a, pts[0]), end(e.b, pts.at(-1))); e.bb = bounds(e.pts); e.dots = [];
  }
}
const endMove = m => { m.b.x = m.x; m.b.y = m.y; m.L.labs = m.labs; for (const [e, pts, bb, d] of m.own) { e.pts = pts; e.bb = bb; e.dots = d; } };
const drop = (m, x, y) => busy('Routing…', async () => {
  const { L, b } = m, path = b.b.path, at = locate(path); endMove(m);
  past.push(new Map(S.pos)); if (past.length > 100) past.shift();
  // 안쪽을 옮겨도 바깥 배치가 흔들리지 않도록 상위도 함께 고정한다.
  for (let q = root; ; q = q.boxes.find(o => L.path === o.b.path || L.path.startsWith(o.b.path + SEP)).inner) { S.pos.set(q.path, capture(q)); if (q === L) break; }
  const P = S.pos.get(L.path), all = Object.entries(P.b).filter(([k]) => k !== path).map(([, [x, y, w, h]]) => ({ x, y, w, h }));
  const [nx, ny] = freeSpot({ x, y, w: b.w, h: b.h }, all); P.b[path] = [nx, ny, b.w, b.h];
  // 왼쪽이나 위로 벗어나면 나머지를 밀어 자리를 만든다.
  const lx = Math.max(26, ...L.ports.filter(p => p.side === 'W' && p.lx != null).map(p => p.lx + p.lw + 40)), up = v => Math.max(0, Math.ceil(v / GRID) * GRID), dx = up(lx - nx), dy = up(HEAD + 16 - ny);
  if (dx || dy) { for (const q of Object.values(P.b)) { q[0] += dx; q[1] += dy; } for (const k in P.p) P.p[k] += dy; }
  if (!await relayout()) return;
  const to = locate(path); V.x += (at.x + (nx - x) - to.x) * V.k; V.y += (at.y + (ny - y) - to.y) * V.k; draw(); arranged();
});
const arranged = () => { $('bAuto').hidden = !S.pos.size; };
async function undo() {
  if (!past.length || drag) return;
  S.pos = past.pop(); await busy('Laying out…', relayout); draw(); arranged();
}
$('bAuto').onclick = () => busy('Laying out…', async () => { past.push(S.pos); S.pos = new Map(); await relayout(); fit(); arranged(); });
cv.addEventListener('pointerdown', e => {
  if (drag) return;
  cv.setPointerCapture(e.pointerId); anim++;
  drag = { x: e.offsetX, y: e.offsetY, vx: V.x, vy: V.y, moved: false, grab: root && !e.button && !space && !busyN ? grabAt(e.offsetX, e.offsetY) : null };
});
cv.addEventListener('contextmenu', e => e.preventDefault());
cv.addEventListener('pointermove', e => {
  if (drag) {
    const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; if (drag.grab) drag.mv = startMove(drag.grab); }
    if (!drag.moved) return;
    const m = drag.mv; $('tip').hidden = true;
    if (m) { moveTo(m, snapTo(m.x + dx / V.k), snapTo(m.y + dy / V.k)); cv.style.cursor = 'move'; }
    else { V.x = drag.vx + dx; V.y = drag.vy + dy; cv.style.cursor = 'grabbing'; }
    draw(); return;
  }
  const h = hitAt(e.offsetX, e.offsetY), tip = $('tip');
  let hv = h && h.edge || null;
  if (h && h.node && !h.bg) { const at = h.node.path.lastIndexOf(SEP), L = (cache.get((nodes.get(h.node.path) || {}).parent) || {}).layout; if (L && at > 0) hv = { L, i: L.boxes.findIndex(b => b.b.path === h.node.path) }; }
  const was = hover || {}, now = hv || {};
  if (now.i !== was.i || now.L !== was.L || (now.pts || null) !== (was.pts || null)) { hover = hv; draw(); }
  cv.style.cursor = h && h.grip ? 'move' : h && (h.act || h.edge || (h.node && !h.bg)) ? 'pointer' : 'grab';
  let t = '';
  if (h && h.edge) t = (h.edge.proto ? protoName(h.edge.proto) + '\n' : '') + h.edge.all.slice(0, 8).map(n => { const q = h.L.md.nets[n]; return q[0] + (q[1] > 1 ? ` [${q[1]}b]` : ''); }).join('\n') + (h.edge.all.length > 8 ? `\n+${h.edge.all.length - 8} more` : '') + (h.edge.cdc.length ? `\nCDC candidates: ${h.edge.cdc.length}` : '');
  else if (h && h.tip) t = h.tip;
  else if (h && h.node && !h.bg) { const m = D.modules[h.node.mod]; t = m.n + '\n' + h.node.name + (m.k === 'b' ? '\nUndefined' : `\nFF ${full(ffOf(h.node))} bits`); if (DOM[O.color]) t += domainMix(h.node, O.color).slice(0, 4).map(([n, v]) => `\n${short(n)}: ${full(v)}`).join(''); }
  tip.hidden = !t; tip.textContent = t; tip.style.left = Math.min(e.offsetX + 14, VW - 220) + 'px'; tip.style.top = e.offsetY + 16 + 'px';
});
cv.addEventListener('pointerup', e => {
  const d = drag; drag = null; cv.style.cursor = 'grab'; $('tip').hidden = true;
  if (d && d.mv) { const { x, y } = d.mv.b; if (x === d.mv.x && y === d.mv.y) { endMove(d.mv); draw(); } else drop(d.mv, x, y); return; }
  if (!d || d.moved || e.button) return;
  const h = hitAt(e.offsetX, e.offsetY);
  if (h && h.act) return h.act();
  if (h && h.edge) { hl = trace(h.L.path, h.edge.all); sel = null; showEdge(h.L, h.edge); }
  else if (h && h.node) { select(h.node); if (h.bg) hl = null; }
  else { sel = hl = null; $('side').hidden = true; }
  draw(); syncTree();
});
const cancelDrag = () => { if (drag && drag.mv) endMove(drag.mv); drag = null; draw(); };
cv.addEventListener('pointercancel', cancelDrag);
cv.addEventListener('pointerleave', () => { $('tip').hidden = true; if (hover) { hover = null; draw(); } });
cv.addEventListener('dblclick', e => { const h = hitAt(e.offsetX, e.offsetY); if (!h || !h.node) return; h.bg && !h.grip ? zoomTo(locate(h.node.path)) : openSource(h.node.mod); });
cv.addEventListener('wheel', e => {
  e.preventDefault(); if (drag) return; anim++;
  const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? .01 : .0016)), k = Math.min(1e6, Math.max(1e-4, V.k * f));
  V.x = e.offsetX - (e.offsetX - V.x) * k / V.k; V.y = e.offsetY - (e.offsetY - V.y) * k / V.k; V.k = k; draw();
}, { passive: false });
new ResizeObserver(draw).observe($('stage'));

/* ---------- 포트 고르기 ---------- */
// 포트를 버스와 이름 앞말로 묶는다. 묶음 하나가 체크박스 하나다.
function portSets(md) {
  const P = md.ports, out = [], tok = i => P[i].n.split('_');
  const bus = m => { const q = protocol(m.map(i => [P[i].n, P[i].d === 'i', typeOf(P[i])])); return q && !q.soft ? q : null; };
  const names = m => m.length === 1 ? P[m[0]].n : commonPrefix(m.map(i => P[i].n)).replace(/_[^_]+$/, '_') + '*';
  const cut = (m, depth) => {
    const q = bus(m);
    if (q && q.count === 1) {
      const set = new Set(q.names), rest = m.filter(i => !set.has(bare1(P[i].n)));
      if (depth && rest.length <= m.length * .3 && !bus(rest)) { out.push({ m, label: `${names(m)} (${q.name})` }); return []; }
    }
    if (depth && m.length <= 12 && !(q && q.count > 1)) { out.push({ m, label: names(m) }); return []; }
    const sub = new Map(); for (const i of m) { const t = tok(i).slice(0, depth + 1).join('_'); sub.has(t) ? sub.get(t).push(i) : sub.set(t, [i]); }
    if (sub.size === 1) { if (depth < Math.max(...m.map(i => tok(i).length))) return cut(m, depth + 1); out.push({ m, label: names(m) }); return []; }
    const left = []; for (const g of sub.values()) if (g.length > 1) left.push(...cut(g, depth + 1)); else left.push(...g);
    if (depth && left.length) { out.push({ m: left, label: names(left) }); return []; }
    return left;
  };
  const clocks = [], plain = [];
  P.forEach((p, i) => p.d === 'f' ? out.push({ m: [i], label: p.n + (p.t ? ` (${p.t})` : '') }) : roleOf(p) ? clocks.push(i) : plain.push(i));
  let left = plain.length ? cut(plain, 0) : [];
  for (let q; left.length > 1 && (q = bus(left));) {   // 앞말이 없는 버스 (paddr, psel, ...)
    const set = new Set(q.names), m = left.filter(i => set.has(bare1(P[i].n))); if (!m.length) break;
    out.push({ m, label: protoName(q) }); left = left.filter(i => !m.includes(i));
  }
  out.sort((a, b) => a.m[0] - b.m[0]);
  if (left.length) out.push({ m: left, label: out.length ? 'Other ports' : 'Ports' });
  if (clocks.length) out.push({ m: clocks, label: 'Clocks and resets' });
  return out;
}
const DIR = { i: 'input', o: 'output', b: 'inout', f: 'interface', '?': 'unknown' };
let hideTimer = 0;
function setPorts(list, on) {   // list: [모듈 이름, 포트 이름들]의 목록
  for (const [n, names] of list) { const h = H.get(n) || new Set(); for (const p of names) on ? h.delete(p) : h.add(p); H.set(n, h); }
  syncPorts(); clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {   // 잇달아 누르면 한 번만 다시 배치한다
    hideV++; store('ports:' + D.root, packHidden()).catch(e => console.warn(e.message));
    busy('Laying out…', relayout);
  }, 200);
}
function syncPorts() {
  document.querySelectorAll('input.port').forEach(c => { const [n, names] = c.what, h = H.get(n), off = h ? names.filter(p => h.has(p)).length : 0; c.checked = !off; c.indeterminate = off > 0 && off < names.length; });
  let n = 0; if (D) { const real = new Map(); for (const md of modNow.values()) { const k = D.modules[md.mod].n; if (!real.has(k)) real.set(k, md.ports); } for (const [k, h] of H) n += real.has(k) ? real.get(k).filter(p => h.has(p.n)).length : 0; }
  $('portSum').textContent = n ? `Ports (${full(n)} hidden)` : 'Ports';
}
const portBox = (mod, names, text) => {
  const l = el('label', 'pick1'), c = el('input', 'port'); c.type = 'checkbox'; c.what = [mod, names];
  c.onchange = () => setPorts([c.what], c.checked); l.onclick = e => e.stopPropagation(); l.append(c, el('span', '', text)); return l;
};
// 한 모듈의 묶음 목록. find가 있으면 이름이 맞는 포트만 남긴다.
function portList(md, find = '', open = false) {
  const mod = D.modules[md.mod].n, box = el('div', 'ports'), shownNames = [];
  for (const g of portSets(md)) {
    const m = find && !g.label.toLowerCase().includes(find) ? g.m.filter(i => md.ports[i].n.toLowerCase().includes(find)) : g.m; if (!m.length) continue;
    const names = m.map(i => md.ports[i].n); shownNames.push(...names);
    const rows = d => { for (const i of m) { const p = md.ports[i], r = el('div', 'prow'); r.append(portBox(mod, [p.n], p.n + (p.t && p.d !== 'f' ? ` (${p.t})` : '')), el('span', 'dim', DIR[p.d]), el('span', 'dim r', p.d === 'f' ? '' : p.w)); d.append(r); } syncPorts(); };
    if (g.m.length === 1) { rows(box); continue; }
    const d = el('details'), s = el('summary'); s.append(portBox(mod, names, g.label), el('span', 'dim', ` ${m.length}`)); d.append(s); box.append(d);
    let made = false; const fill1 = () => { if (!made) { made = true; rows(d); } };
    d.ontoggle = () => { if (d.open) fill1(); };
    if (open || find && m.length <= 30) { fill1(); d.open = true; }
  }
  return { box, what: [mod, shownNames] };
}
// 위쪽 Ports 단추: 지금 화면에 보이는 모듈의 포트를 한곳에서 고른다.
let portWhat = [];
function drawPorts() {
  const b = $('portMods'), find = $('portFind').value.trim().toLowerCase(), done = new Set(), mds = []; b.replaceChildren(); portWhat = []; if (!root) return;
  const add = mod => { const n = D.modules[mod].n, md = modNow.get(mod); if (!done.has(n) && md && md.ports.length) { done.add(n); mds.push(md); } };
  const walk = L => { add(L.mod); for (const q of L.boxes) q.inner ? walk(q.inner) : add(q.b.mod); }; walk(root);
  for (const md of mds) {
    const n = D.modules[md.mod].n, q = portList(md, find); if (!q.what[1].length) continue;
    portWhat.push(q.what);
    const d = el('details', 'pmod'), s = el('summary'); s.append(portBox(n, q.what[1], n), el('span', 'dim', ` ${q.what[1].length}`)); d.append(s, q.box); d.open = !!find || mds.length === 1 || !!sel && sel.mod === md.mod; b.append(d);
  }
  if (!portWhat.length) b.append(el('div', 'dim', 'No matching ports'));
  syncPorts();
}
$('ports').ontoggle = () => { if ($('ports').open) drawPorts(); };
$('portFind').oninput = drawPorts;
$('portAll').onclick = () => setPorts(portWhat, true);
$('portNone').onclick = () => setPorts(portWhat, false);

/* ---------- 소스 열기 ---------- */
let noteTimer = 0;
const note = t => { clearTimeout(noteTimer); $('busy').textContent = t; $('busy').hidden = false; noteTimer = setTimeout(() => { if ($('busy').textContent === t) $('busy').hidden = true; }, 2500); };
async function openSource(mod) {
  const m = D.modules[mod]; if (m.k === 'b') return note(`${m.n} has no source file (undefined module)`);
  const r = await busy('Opening editor…', () => api(`/api/edit?id=${mod}&editor=${O.editor}`, { method: 'POST' }));
  if (r) note(`${m.file}:${m.line} opened in ${r.editor}`);
}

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
  s.replaceChildren(el('h3', '', m.n), el('div', 'dim', n.stack ? `${n.stack} identical instances` : shown(n.path)));
  s.append(el('div', 'dim', m.k === 'b' ? 'Module definition not found. Port directions are inferred from the connections.' : `${m.file}:${m.line}`));
  const btns = el('div', 'row'); btns.style.marginTop = '8px';
  const add = (t, f) => { const b = el('button', '', t); b.onclick = f; btns.append(b); };
  if (m.ty) s.append(el('p', '', `${{ fsm: 'FSM', fifo: 'FIFO', mem: 'Memory' }[m.ty]}: ${m.why}`));
  if (inside(m)) s.append(el('div', 'dim', `Contains ${inside(m)}`));
  if (m.k !== 'b') add('Open source', () => openSource(n.mod));
  add('Zoom in', () => zoomTo(locate(n.path)));
  const up = n.path.slice(0, n.path.lastIndexOf(SEP));
  if (cache.has(up)) S.focus.get(up) === n.path ? add('Show all blocks', () => focusOn(up, null)) : cache.get(up).layout.boxes.length > 2 && add('Show only connected blocks', () => focusOn(up, n.path));
  if (md.fsm.length) add(md.fsm.length > 1 ? `State diagrams (${md.fsm.length})` : 'State diagram', () => fsmDialog(n.mod));
  if (n.stackId) add('Stack again', () => toggle(S.unstacked, n.stackId, n.path.slice(0, n.path.lastIndexOf(SEP))));
  s.append(btns);
  if (m.k !== 'b') {
    s.append(el('h4', '', 'Registers'), table(['', '>This module', '>Incl. children'], [['FF bits', full(m.ff), full(m.tff)], ['Memory array bits', full(m.mem), full(m.tmem)], ['Latch bits', full(m.lat), full(m.tlat)]]));
    if (md.regs.length) {
      const d = el('details'); d.append(el('summary', '', `Register list (${md.regs.length})`), table(['Name', '>Bits', 'Clock', 'Reset'], md.regs.slice(0, 500).map(r => [r[0] + (r[2] === 'm' ? ' (memory)' : r[2] === 'l' ? ' (latch)' : ''), full(r[1]), r[3] ? `${r[4]} ${r[3]}` : '', { async: 'async ', sync: 'sync ' }[r[5]] ? { async: 'async ', sync: 'sync ' }[r[5]] + r[6] : 'none'])));
      s.append(d);
    }
  }
  for (const [kind, head] of [['clk', 'Clock'], ['rst', 'Reset']]) {
    const dm = domainMix(n, kind);
    if (dm.length) s.append(el('h4', '', head + ' domains'), table([head, '>FF bits'], dm.slice(0, 50).map(([q, v]) => [short(q), full(v)])));
  }
  const over = new Set(n.insts && n.insts[0].o || []);
  if (m.p.length) s.append(el('h4', '', over.size ? `Parameters (${over.size} overridden)` : 'Parameters'), table(['Name', 'Value', ''], [...m.p].sort((a, b) => over.has(b[0]) - over.has(a[0])).map(q => [...q, over.has(q[0]) ? 'overridden' : 'default'])));
  const ports = portList(md, '', md.ports.length <= 20), head = el('h4'); head.append(portBox(m.n, ports.what[1], `Ports (${md.ports.length})`));
  if (md.ports.length) s.append(head, el('div', 'dim', 'Uncheck to hide a port and its wires on every instance of this module.'), ports.box);
  syncPorts();
  s.hidden = false;
}
function showEdge(L, e) {
  const s = $('side');
  s.replaceChildren(el('h3', '', `${e.all.length} signals, ${full(e.bits)} bits`), el('div', 'dim', shown(L.path)));
  if (e.proto) s.append(el('p', '', `Looks like ${protoName(e.proto)}${e.lead ? `, driven by ${(q => q.b < 0 ? D.modules[L.mod].n + ' boundary' : L.boxes[q.b].b.name)(e[e.lead])}` : ''}. Guessed from port names and types.`));
  const name = q => q.b === -1 ? D.modules[L.mod].n + ' boundary' : q.b === -2 ? 'Logic' : L.boxes[q.b].b.name;
  const list = (a, b, nets) => {
    const t = table(['Signal', '>Width', ''], nets.map(n => [L.md.nets[n][0], L.md.nets[n][1], L.cross.has(n) ? 'CDC candidate' : '']));
    [...t.tBodies[0].rows].forEach((r, i) => { r.className = 'pick'; r.onclick = () => { hl = trace(L.path, [nets[i]]); draw(); t.querySelectorAll('.on').forEach(x => x.classList.remove('on')); r.classList.add('on'); }; });
    s.append(el('h4', '', `${name(a)} to ${name(b)}`), t);
  };
  list(e.a, e.b, e.nets);  if (e.back) list(e.b, e.a, e.back);
  for (const o of e.also || []) { list(o.a, o.b, o.nets); if (o.back) list(o.b, o.a, o.back); }
  s.hidden = false;
}

/* ---------- 계층 트리 ---------- */
const treeOpen = new Set();
function syncTree() {
  const t = $('tree'); t.replaceChildren();
  if (!D) return;
  const row = (name, mod, path, depth) => {
    const m = D.modules[mod], r = el('div', 'n' + (sel && sel.path === path ? ' sel' : ''));
    r.style.paddingLeft = depth * 14 + 4 + 'px';
    const a = el('span', 'a', m.kids.length ? (treeOpen.has(path) ? '−' : '+') : '');
    a.onclick = e => { e.stopPropagation(); treeOpen.has(path) ? treeOpen.delete(path) : treeOpen.add(path); syncTree(); };
    r.append(a, el('span', '', name), el('span', 'dim', depth ? m.n : ''));
    r.title = `${name} : ${m.n}`; r.onclick = () => go(path); t.append(r);
    if (treeOpen.has(path)) {
      m.kids.slice(0, 400).forEach(([n, id]) => row(n, id, path + SEP + n, depth + 1));
      if (m.kids.length > 400) { const x = el('div', 'dim', `${full(m.kids.length - 400)} more (use search)`); x.style.paddingLeft = depth * 14 + 34 + 'px'; t.append(x); }
    }
  };
  const top = D.tops[topIdx]; row(top.n, top.m, top.n, 0);
}
// 경로까지 펼치고 이동
const go = path => busy('Laying out…', async () => {
  const parts = path.split(SEP); let p = parts[0], mod = D.tops[topIdx].m, inst = null;
  for (let i = 1; i < parts.length; i++) {
    if (i > 1) S.open.add(p);
    const md = await getMod(mod); inst = md.insts.find(q => q.n === parts[i]);
    if (!inst) return;
    // 묶음 안에 있으면 풀어 준다
    const st = makeBlocks(p, md).find(b => b.stack && b.insts.includes(inst));
    if (st) S.unstacked.add(st.path);
    const f = S.focus.get(p), nx = p + SEP + parts[i];
    if (f && f !== nx && !(cache.has(p) && cache.get(p).layout.boxes.some(b => b.b.path === nx))) S.focus.delete(p);   // 가려진 블록이면 집중 보기를 푼다
    treeOpen.add(p); p = nx; mod = inst.m;
  }
  await relayout();
  const L = (cache.get(parts.slice(0, -1).join(SEP)) || {}).layout, b = L && L.boxes.find(x => x.b.path === path);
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
    while (level.length && found.length < 60) {
      const next = [];
      for (const [p, id] of level) {
        if (!any(id)) continue;
        for (const [n, k] of D.modules[id].kids) {
          if (n.toLowerCase().includes(q) || D.modules[k].n.toLowerCase().includes(q)) { found.push([p + SEP + n, k]); if (found.length >= 60) break; }
          if (next.length < 20000) next.push([p + SEP + n, k]);
        }
        if (found.length >= 60) break;
      }
      level = next;
    }
  }
  const r = $('results'); r.replaceChildren(); r.hidden = !q;
  if (!found.length) r.append(el('div', 'dim', 'No results'));
  found.forEach(([p, k], i) => { const d = el('div', i ? '' : 'on'); d.append(el('b', '', D.modules[k].n), document.createTextNode('  '), el('span', 'dim', shown(p))); d.onmousedown = e => { e.preventDefault(); pick(i); }; r.append(d); });
}
// 모듈 id가 처음 나타나는 경로
function pathTo(id) {
  const top = D.tops[topIdx], has = new Map();
  const any = m => { if (m === id) return true; if (!has.has(m)) { has.set(m, false); has.set(m, D.modules[m].kids.some(k => any(k[1]))); } return has.get(m); };
  if (!any(top.m)) return null;
  let p = top.n, m = top.m;
  while (m !== id) { const k = D.modules[m].kids.find(q => any(q[1])); p += SEP + k[0]; m = k[1]; }
  return p;
}
let sigTimer = 0;
function searchSignals(q) {
  clearTimeout(sigTimer); q = q.trim(); if (q.length < 2 || !D) return;
  sigTimer = setTimeout(async () => {
    let list; try { list = await api('/api/signals?q=' + encodeURIComponent(q)); } catch { return; }
    if ($('search').value.trim() !== q || $('results').hidden) return;
    const r = $('results'); if (!found.length) r.replaceChildren();
    for (const [m, n, name] of list) {
      const p = pathTo(m); if (!p) continue;
      const i = found.length, d = el('div', i ? '' : 'on'); found.push([p, m, n]);
      d.append(el('span', 'tag', 'signal'), el('b', '', name), document.createTextNode('  '), el('span', 'dim', shown(p) + (D.modules[m].use > 1 ? ` +${full(D.modules[m].use - 1)} more` : '')));
      d.onmousedown = e => { e.preventDefault(); pick(i); }; r.append(d);
    }
    if (!found.length) r.append(el('div', 'dim', 'No results'));
  }, 180);
}
// 신호가 있는 모듈까지 이동해 펼치고, 그 신호의 경로를 강조한다.
async function goSignal(path, mod, net) {
  if (D.modules[mod].kids.length) S.open.add(path);
  await go(path);
  hl = trace(path, [net]); sel = null;
  const md = await getMod(mod), n = md.nets[net], s = $('side');
  const L = (cache.get(path) || {}).layout, seenIn = L && L.lines.some(e => e.all.includes(net));
  s.replaceChildren(el('h3', '', n[0]), el('div', 'dim', shown(path)), el('p', '', `${full(n[1])} bits` + (n[3] === 'c' ? ', clock' : n[3] === 'r' ? ', reset' : '')));
  if (!seenIn) s.append(el('p', 'dim', n[3] && O.hideClk ? 'Clock and reset lines are hidden in Options.' : 'This signal does not connect blocks inside this module.'));
  const uses = []; for (const i of md.insts) for (let k = 0; k < i.c.length; k += 2) if (i.c[k + 1] === net) uses.push([i.n, (await getMod(i.m)).ports[i.c[k]].n]);
  const own = md.ports.filter(p => p.net === net).map(p => ['Module port', p.n]);
  if (uses.length + own.length) s.append(el('h4', '', 'Connected to'), table(['Instance', 'Port'], [...own, ...uses]));
  const reg = md.regs.find(q => q[0] === n[0]); if (reg) s.append(el('p', '', `Register, ${full(reg[1])} bits, ${reg[4]} ${reg[3]}`));
  s.hidden = false; draw();
}
const pick = i => { if (!found[i]) return; $('results').hidden = true; $('search').blur(); const [p, m, n] = found[i]; n == null ? go(p) : goSignal(p, m, n); };
const runSearch = v => { search(v); searchSignals(v); };
$('search').oninput = e => runSearch(e.target.value);
$('search').onfocus = e => e.target.value && runSearch(e.target.value);
$('search').onblur = () => { $('results').hidden = true; };
$('search').onkeydown = e => {
  if (e.key === 'Enter') pick(fi);
  else if (e.key === 'Escape') e.target.blur();
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const c = $('results').children; if (c[fi]) c[fi].classList.remove('on'); fi = Math.max(0, Math.min(found.length - 1, fi + (e.key === 'ArrowDown' ? 1 : -1))); if (c[fi]) { c[fi].classList.add('on'); c[fi].scrollIntoView({ block: 'nearest' }); } }
};
addEventListener('keyup', e => { if (e.key === ' ') space = false; });
addEventListener('blur', () => { space = false; });
addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && root && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && !document.querySelector('dialog[open]')) { e.preventDefault(); return undo(); }
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); $('search').focus(); }
  else if (e.key === 'f' || e.key === 'F') fit();
  else if (e.key === ' ' && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'SUMMARY') { e.preventDefault(); space = true; }
  else if (e.key === 'Escape' && drag) cancelDrag();
  else if (e.key === 'Escape') { sel = hl = null; $('side').hidden = true; draw(); syncTree(); }
});

/* ---------- 상태 전이도 ---------- */
const FS = { w: 0, h: 0, box: null };
async function fsmDialog(mod, pick = 0) {
  const md = await getMod(mod), f = md.fsm[pick], m = D.modules[mod]; if (!f) return;
  $('fsmTitle').textContent = `${m.n}: ${f.n}`;
  const sel = $('fsmSel'); sel.hidden = md.fsm.length < 2;
  sel.replaceChildren(...md.fsm.map((q, i) => { const o = el('option', '', q.n); o.value = i; return o; })); sel.value = pick; sel.onchange = () => fsmDialog(mod, +sel.value);
  const { svg, W, H } = await fsmSvg(f);
  const v = $('fsmView'); v.innerHTML = svg; FS.w = W; FS.h = H; FS.box = null;
  $('fsmSvg').onclick = () => download(new Blob([svg], { type: 'image/svg+xml' }), `${m.n}_${f.n}.svg`.replace(/[^\w.-]+/g, '_'));
  const t = table(['#', 'From', 'To', 'Condition', '>Line'], f.t.map(([a, b, c, l], i) => [i + 1, a < 0 ? 'any state' : f.s[a], f.s[b], c || 'always', l]));
  const mark = i => { v.querySelectorAll('.on').forEach(q => q.classList.remove('on')); [...t.tBodies[0].rows].forEach((r, k) => r.classList.toggle('on', k === i)); if (i >= 0) v.querySelectorAll(`[data-t="${i}"]`).forEach(q => q.classList.add('on')); };
  [...t.tBodies[0].rows].forEach((r, i) => { r.onmouseenter = () => mark(i); r.onmouseleave = () => mark(-1); });
  v.querySelectorAll('[data-t]').forEach(q => { q.onmouseenter = () => mark(+q.dataset.t); q.onmouseleave = () => mark(-1); });
  $('fsmTable').replaceChildren(el('p', 'dim', `${f.s.length} states, ${f.t.length} transitions, ${m.file}. Numbers on the arrows refer to this table. Staying in a state is not drawn.` + (f.o ? ` ${f.o} next-state assignments use signals that could not be traced, so some transitions may be missing.` : '')), t);
  if (!$('dlgFsm').open) $('dlgFsm').showModal();
}
async function fsmSvg(f) {
  const cond = f.t.map(([, , c], i) => c && c.length <= 26 && !c.includes('\n') ? c : c ? `(${i + 1})` : '');
  const any = f.t.some(t => t[0] < 0), id = i => i < 0 ? 'any' : 's' + i;
  const node = (i, t) => ({ id: id(i), width: Math.max(70, textW(t, 14, true) + 34), height: 38 });
  const run = dir => elk.layout({
    id: 'fsm', children: [...(f.r >= 0 ? [{ id: 'reset', width: 10, height: 10 }] : []), ...f.s.map((t, i) => node(i, t)), ...(any ? [node(-1, 'any state')] : [])],
    edges: [...(f.r >= 0 ? [{ id: 'er', sources: ['reset'], targets: [id(f.r)], labels: [{ text: 'reset', width: textW('reset', 12) + 4, height: 14 }] }] : []),
      ...f.t.map(([a, b], i) => ({ id: 'e' + i, sources: [id(a)], targets: [id(b)], labels: cond[i] ? [{ text: cond[i], width: textW(cond[i], 12) + 4, height: 14 }] : [] }))],
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': dir, 'elk.edgeRouting': 'ORTHOGONAL', 'elk.spacing.nodeNode': '40', 'elk.layered.spacing.nodeNodeBetweenLayers': '34',
      'elk.spacing.edgeEdge': '16', 'elk.spacing.edgeNode': '20', 'elk.layered.spacing.edgeEdgeBetweenLayers': '14', 'elk.layered.spacing.edgeNodeBetweenLayers': '18', 'elk.spacing.edgeLabel': '3',
      'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST', 'elk.layered.feedbackEdges': 'true', 'elk.layered.thoroughness': '20', 'elk.padding': '[top=16,left=16,bottom=16,right=16]',
    },
  });
  // 창(가로가 긴 모양)에 더 크게 들어가는 방향을 고른다.
  const size = r => Math.max(r.width / 2.3, r.height), a = await run('DOWN'), b2 = f.s.length > 5 ? await run('RIGHT') : a, g = size(b2) < size(a) ? b2 : a;
  const esc = SvgCtx.prototype.esc, o = [], n = v => +v.toFixed(1), W = Math.ceil(g.width), H = Math.ceil(g.height);
  const text = (t, x, y, px, more = '') => `<text x="${n(x)}" y="${n(y)}" font-size="${px}" dominant-baseline="central" ${more}>${esc(t)}</text>`;
  for (const e of g.edges) {
    const i = e.id === 'er' ? -1 : +e.id.slice(1), q = e.sections.flatMap(s => [s.startPoint, ...(s.bendPoints || []), s.endPoint]).map(p => [p.x, p.y]);
    for (let k = q.length - 1; k > 0; k--) {   // 라벨 자리 때문에 비스듬해진 구간은 직각으로 꺾는다
      const [a, b] = [q[k - 1], q[k]];
      if (Math.abs(a[0] - b[0]) < .5 || Math.abs(a[1] - b[1]) < .5) continue;
      const v = Math.abs(a[1] - b[1]) > Math.abs(a[0] - b[0]);
      q.splice(k, 0, ...(v ? [[a[0], (a[1] + b[1]) / 2], [b[0], (a[1] + b[1]) / 2]] : [[(a[0] + b[0]) / 2, a[1]], [(a[0] + b[0]) / 2, b[1]]]));
    }
    const hd = arrow1(q); let d = `M${n(q[0][0])} ${n(q[0][1])}`;
    for (let k = 1; k < q.length - 1; k++) {   // 꺾이는 곳을 둥글게
      const [a, b, c] = [q[k - 1], q[k], q[k + 1]], la = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, lc = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1, r = Math.min(9, la / 2, lc / 2);
      d += `L${n(b[0] + (a[0] - b[0]) * r / la)} ${n(b[1] + (a[1] - b[1]) * r / la)}Q${n(b[0])} ${n(b[1])} ${n(b[0] + (c[0] - b[0]) * r / lc)} ${n(b[1] + (c[1] - b[1]) * r / lc)}`;
    }
    d += `L${n(q.at(-1)[0])} ${n(q.at(-1)[1])}`;
    o.push(`<g class="t"${i >= 0 ? ` data-t="${i}"` : ''}><path d="${d}" fill="none" stroke="#fff" stroke-opacity="0" stroke-width="10"/><path class="l" d="${d}" fill="none" stroke="#000" stroke-width="1.3"/><path class="h" d="${hd}" fill="#000"/>${(e.labels || []).map(l => text(l.text, l.x + 2, l.y + 7, 12, 'font-style="italic"')).join('')}</g>`);
  }
  for (const c of g.children) {
    const mx = c.x + c.width / 2, my = c.y + c.height / 2;
    if (c.id === 'reset') { o.push(`<circle cx="${n(mx)}" cy="${n(my)}" r="5" fill="#000"/>`); continue; }
    const i = c.id === 'any' ? -1 : +c.id.slice(1), el = (dx, dy) => `<rect x="${n(c.x + dx)}" y="${n(c.y + dy)}" width="${n(c.width - 2 * dx)}" height="${n(c.height - 2 * dy)}" rx="${19 - dy}" stroke="#000" stroke-width="1.3" fill="${i === f.r ? '#cfe0f3' : '#fff'}"${i < 0 ? ' stroke-dasharray="5 3"' : ''}/>`;
    o.push(el(0, 0) + text(i < 0 ? 'any state' : f.s[i], mx, my, 14, `text-anchor="middle" ${i < 0 ? 'font-style="italic"' : 'font-weight="600"'}`));
  }
  return { W, H, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT.replace(/"/g, '')}"><rect width="${W}" height="${H}" fill="#fff"/>${o.join('\n')}</svg>` };
}
function arrow1(q) {
  const [ax, ay] = q.at(-2), [bx, by] = q.at(-1), dx = Math.abs(bx - ax) > Math.abs(by - ay) ? Math.sign(bx - ax) : 0, dy = dx ? 0 : Math.sign(by - ay), len = 11, half = 4, n = v => +v.toFixed(1);
  const at = (l, h) => `${n(bx - dx * l - dy * h)} ${n(by - dy * l - dx * h)}`;
  q[q.length - 1] = [bx - dx * len * .8, by - dy * len * .8];
  return `M${n(bx)} ${n(by)}L${at(len, half)}L${at(len * .8, 0)}L${at(len, -half)}Z`;
}
{ // 휠로 확대, 끌어서 이동
  const v = $('fsmView'), view = () => { const r = v.getBoundingClientRect(), z = Math.max(FS.w / r.width, FS.h / r.height, .6); return FS.box = FS.box || { x: FS.w / 2 - r.width * z / 2, y: FS.h / 2 - r.height * z / 2, z }; };
  const put = () => { const r = v.getBoundingClientRect(), b = view(), s = v.firstElementChild; s.setAttribute('width', r.width); s.setAttribute('height', r.height); s.setAttribute('viewBox', `${b.x} ${b.y} ${r.width * b.z} ${r.height * b.z}`); };
  v.addEventListener('wheel', e => { e.preventDefault(); const r = v.getBoundingClientRect(), b = view(), z = Math.max(1e-5, Math.min(100, b.z * Math.exp(e.deltaY * .0016))), px = e.clientX - r.left, py = e.clientY - r.top; b.x += px * (b.z - z); b.y += py * (b.z - z); b.z = z; put(); }, { passive: false });
  v.addEventListener('pointerdown', e => { v.setPointerCapture(e.pointerId); FS.drag = [e.clientX, e.clientY]; });
  v.addEventListener('pointermove', e => { if (!FS.drag) return; const b = view(); b.x -= (e.clientX - FS.drag[0]) * b.z; b.y -= (e.clientY - FS.drag[1]) * b.z; FS.drag = [e.clientX, e.clientY]; put(); });
  v.addEventListener('pointerup', () => { FS.drag = null; });
  new ResizeObserver(() => { if (v.firstElementChild && v.clientWidth) { FS.box = null; put(); } }).observe(v);
  new MutationObserver(() => { if (v.firstElementChild && v.clientWidth) put(); }).observe(v, { childList: true });
  $('fsmClose').onclick = () => $('dlgFsm').close();
}

/* ---------- 표 (FF 리포트, 분석 메시지) ---------- */
let sortKey = 'tot', sortDir = -1;
function ffReport() {
  const cols = [['n', 'Module'], ['use', '>Instances'], ['ff', '>FF bits (own)'], ['tot', '>FF bits (own × inst.)'], ['tff', '>FF bits (incl. children)'], ['mem', '>Memory bits'], ['lat', '>Latch bits'], ['file', 'File']];
  const rows = D.modules.filter(m => m.k === 'm' && m.use).map(m => ({ ...m, tot: m.ff * m.use }));
  rows.sort((a, b) => (a[sortKey] > b[sortKey] ? 1 : a[sortKey] < b[sortKey] ? -1 : 0) * sortDir);
  const t = table(cols.map(c => c[1] + (c[0] === sortKey ? (sortDir < 0 ? ' (desc)' : ' (asc)') : '')), rows.slice(0, 3000).map(m => cols.map(([k]) => k === 'n' ? m.n + (m.p.length ? ` #(${m.p.map(p => p.join('=')).join(', ').slice(0, 80)})` : '') : typeof m[k] === 'number' ? full(m[k]) : m[k])));
  [...t.tHead.rows[0].cells].forEach((c, i) => { c.onclick = () => { const k = cols[i][0]; sortDir = sortKey === k ? -sortDir : k === 'n' || k === 'file' ? 1 : -1; sortKey = k; ffReport(); }; });
  const top = D.modules[D.tops[0].m];
  $('tblTitle').textContent = `FF report: ${top.n}, ${full(top.tff)} FF bits in total`;
  $('tbl').replaceChildren(el('p', 'dim', 'Estimated from RTL, so synthesis results may differ. Memory arrays are not counted as FFs.'), t);
  $('bCsv').hidden = false; if (!$('dlgTable').open) $('dlgTable').showModal();
}
$('bFF').onclick = () => D && ffReport();
$('bCsv').onclick = async () => {
  const r = await fetch('/api/ff.csv', { headers: { 'X-Token': token } });
  download(await r.blob(), `ff_${D.tops[0].n}.csv`);
};
$('bClose').onclick = () => $('dlgTable').close();
$('bIssues').onclick = () => {
  const t = $('tbl'); t.replaceChildren(); $('tblTitle').textContent = 'Analysis messages'; $('bCsv').hidden = true;
  const bb = D.modules.filter(m => m.k === 'b' && m.use);
  if (D.errors) t.append(el('h4', '', `Syntax errors (${full(D.errors)})`), el('p', 'dim', 'Readable parts of files with errors are still drawn. Only the first 5 errors per file are listed.'), table(['File', '>Count', 'Message'], D.problems.map(([f, n, l]) => [f, full(n), l.map(q => `line ${q[0]}: ${q[1]}`).join('\n')])));
  if (D.dups.length) t.append(el('h4', '', `Modules defined more than once (${D.dups.length})`), el('p', 'dim', 'The first file is used. To use another one, exclude the path in Open folder, Advanced options.'), table(['Module', 'File used', 'Files ignored'], D.dups.map(d => [d[0], d[1], d.slice(2).join(', ')])));
  if (bb.length) t.append(el('h4', '', `Undefined modules (${bb.length})`), table(['Module', '>Instances'], bb.sort((a, b) => b.use - a.use).map(m => [m.n, full(m.use)])));
  $('dlgTable').showModal();
};

function cdcReport() {
  const t = $('tbl'); $('bCsv').hidden = true;
  $('tblTitle').textContent = `CDC candidate signals`;
  // 같은 신호를 같은 클럭이 받으면 한 줄로 모으고 보내는 클럭을 나열한다.
  const by = new Map(); for (const q of D.cdc) { const k = [q[0], q[1], q[5]].join('\f'); by.has(k) ? by.get(k)[4].push(q[4]) : by.set(k, [q[0], q[1], q[2], q[3], [q[4]], q[5], q[6]]); }
  const rows = [...by.values()].sort((x, y) => x[6] - y[6]), tb = table(['Signal', '>Width', 'From clock', 'To clock', 'Synchronizer', 'Module path'], rows.map(q => [q[2], full(q[3]), q[4].slice(0, 4).map(short).join('\n') + (q[4].length > 4 ? `\n+${q[4].length - 4} more` : ''), short(q[5]), q[6] ? 'yes (by name)' : '', shown(q[0])]));
  [...tb.tBodies[0].rows].forEach((r, i) => { r.className = 'pick'; r.onclick = () => { $('dlgTable').close(); const p = rows[i][0]; goSignal(p, modAt(p), rows[i][1]); }; });
  $('tblTitle').textContent = `${full(rows.length)} CDC candidate signals, ${full(rows.filter(q => !q[6]).length)} without a visible synchronizer`;
  t.replaceChildren(el('p', 'dim', 'Candidates are found from clock names and connections only. Clocks that are synchronous to each other may be included, and paths through undefined modules are missed. Repeated structures are listed once.' + (D.cdcTotal > D.cdc.length ? ` Collected ${full(D.cdc.length)} of ${full(D.cdcTotal)} combinations.` : '')), tb);
  $('dlgTable').showModal();
}
const modAt = p => p.split(SEP).slice(1).reduce((m, n) => D.modules[m].kids.find(k => k[0] === n)[1], D.tops[0].m);
$('bCdc').onclick = () => { if (topIdx) { topIdx = 0; $('topSel').value = 0; resetState(); start(); } cdcReport(); };

/* ---------- 내보내기 ---------- */
// paint()가 쓰는 캔버스 기능만 흉내 내어 같은 그림을 SVG로 만든다.
class SvgCtx {
  constructor() { this.out = []; this.p = ''; this.globalAlpha = 1; this.dash = []; }
  esc(t) { return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\x00-\x1f]/g, ' '); }
  a() { return this.globalAlpha < 1 ? ` opacity="${this.globalAlpha.toFixed(2)}"` : ''; }
  st() { return ` fill="none" stroke="${this.strokeStyle}" stroke-width="${(+this.lineWidth).toFixed(2)}"` + (this.dash.length ? ` stroke-dasharray="${this.dash.join(' ')}"` : ''); }
  n(v) { return +v.toFixed(1); }
  setTransform() {} setLineDash(d) { this.dash = d; } beginPath() { this.p = ''; }
  moveTo(x, y) { this.p += `M${this.n(x)} ${this.n(y)}`; } lineTo(x, y) { this.p += `L${this.n(x)} ${this.n(y)}`; }
  arc(x, y, r) { x = this.n(x); y = this.n(y); r = this.n(r); this.p += `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`; }
  stroke() { this.out.push(`<path d="${this.p}"${this.st()}${this.a()}/>`); }
  fill() { this.out.push(`<path d="${this.p}" fill="${this.fillStyle}"${this.a()}/>`); }
  rect(x, y, w, h) { return `<rect x="${this.n(x)}" y="${this.n(y)}" width="${this.n(Math.max(0, w))}" height="${this.n(Math.max(0, h))}"`; }
  fillRect(x, y, w, h) { this.out.push(this.rect(x, y, w, h) + ` fill="${this.fillStyle}"${this.a()}/>`); }
  strokeRect(x, y, w, h) { this.out.push(this.rect(x, y, w, h) + this.st() + this.a() + '/>'); }
  fillText(t, x, y) {
    const m = /^(italic )?(600 )?([\d.]+)px/.exec(this.font);
    this.out.push(`<text x="${this.n(x)}" y="${this.n(y)}" font-size="${(+m[3]).toFixed(1)}"${m[1] ? ' font-style="italic"' : ''}${m[2] ? ' font-weight="600"' : ''} fill="${this.fillStyle}" text-anchor="${{ left: 'start', center: 'middle', right: 'end' }[this.textAlign]}" dominant-baseline="central"${this.a()}>${this.esc(t)}</text>`);
  }
}
function toSvg() {
  const keep = [ctx, V, VW, VH, hits, exporting, sel], M = 20, k = 1.25, W = Math.ceil(root.w * k + M * 2), H = Math.ceil(root.h * k + M * 2);
  try {
    ctx = new SvgCtx(); V = { x: M, y: M, k }; VW = W; VH = H; hits = []; exporting = true; sel = null;   // 선택 표시는 그림에 넣지 않는다
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
    container(root, V.x, V.y, 0, { path: root.path, name: root.path, mod: root.mod });
    return { W, H, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT.replace(/"/g, '')}">${ctx.out.join('\n')}</svg>` };
  } finally { [ctx, V, VW, VH, hits, exporting, sel] = keep; }
}
const download = (blob, name) => { const a = el('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
$('bSvg').onclick = () => { if (root) download(new Blob([toSvg().svg], { type: 'image/svg+xml' }), D.tops[topIdx].n + '.svg'); $('exp').open = false; };
$('bPdf').onclick = () => {
  if (!root) return;
  $('exp').open = false;
  // 그림 크기에 맞춘 한 쪽짜리 인쇄 화면. 브라우저 한도(약 5m) 안으로 줄인다.
  const { W, H, svg } = toSvg(), z = Math.min(1, 14000 / Math.max(W, H)), f = el('iframe'); f.style.cssText = 'position:fixed;width:0;height:0;border:0';
  document.body.append(f);
  const d = f.contentDocument; d.open(); d.write(`<!DOCTYPE html><style>@page{size:${Math.ceil(W * z)}px ${Math.ceil(H * z)}px;margin:0}html,body{margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}svg{display:block;width:${W * z}px;height:${H * z - 1}px}</style>${svg}`); d.close(); d.title = D.tops[topIdx].n;
  f.contentWindow.onafterprint = () => setTimeout(() => f.remove(), 500);
  f.contentWindow.focus(); f.contentWindow.print();
};

/* ---------- 뷰 저장 ---------- */
let views = [];
const viewKey = () => 'views:' + D.root;
const snap = name => ({ name, top: D.tops[topIdx].n, open: [...S.open], groups: [...S.groups], unstacked: [...S.unstacked], pos: [...S.pos], focus: [...S.focus], hide: packHidden(), V: { ...V }, w: VW, h: VH, opt: { simple: O.simple, hideClk: O.hideClk, stack: O.stack, group: O.group, hideNc: O.hideNc, logic: O.logic, brief: O.brief, proto: O.proto, color: O.color } });
const applyView = v => busy('Opening view…', async () => {
  const t = D.tops.findIndex(x => x.n === v.top); if (t < 0) throw new Error(`Top module ${v.top} is not in the current design`);
  topIdx = t; $('topSel').value = t; resetState(); S.open = new Set(v.open); S.groups = new Set(v.groups); S.unstacked = new Set(v.unstacked); S.pos = new Map((v.pos || []).map(([p, o]) => [p, { ...o, v: ++posV }])); S.focus = new Map(v.focus || []);
  if (v.hide) { loadHidden(v.hide); hideV++; store('ports:' + D.root, v.hide).catch(e => console.warn(e.message)); }
  Object.assign(O, { brief: false }, v.opt); syncOptions(); saveOptions(); await relayout(); syncTree(); arranged(); syncPorts();
  anim++; V = { k: v.V.k, x: v.V.x + (VW - v.w) / 2, y: v.V.y + (VH - v.h) / 2 }; draw();
});
function drawViews() {
  const b = $('viewList'); b.replaceChildren();
  if (!views.length) b.append(el('div', 'dim', 'No saved views'));
  views.forEach((v, i) => {
    const r = el('div', 'row'), o = el('button', 'grow', v.name), x = el('button', '', 'Delete');
    o.onclick = () => { $('views').open = false; applyView(v); };
    x.onclick = async () => { views.splice(i, 1); drawViews(); await store(viewKey(), views); };
    r.append(o, x); b.append(r);
  });
}
$('viewForm').onsubmit = async e => {
  e.preventDefault(); if (!root) return;
  const name = $('viewName').value.trim() || 'View ' + (views.length + 1);
  views = views.filter(v => v.name !== name); views.push(snap(name)); $('viewName').value = ''; drawViews();
  try { await store(viewKey(), views); } catch (x) { views.pop(); drawViews(); busy('', async () => { throw x; }); }
};

/* ---------- 파일 변경 감지 ---------- */
let lastOpen = null;                     // 마지막 분석 요청 (같은 옵션으로 다시 분석할 때 쓴다)
async function poll() {
  let wait = 3000;
  if (D && O.auto && !document.hidden && !document.querySelector('dialog[open]')) {
    try {
      const c = await api('/api/changed'); wait = Math.max(wait, c.ms * 20);   // 느린 디스크에서는 덜 자주 확인한다
      if (c.changed && lastOpen) {
        const d = await busy('Analyzing changed files…', () => api('/api/open', { method: 'POST', body: lastOpen }));
        if (d) await refresh(d); else wait = 15000;
      }
    } catch { wait = 10000; }
  }
  setTimeout(poll, wait);
}
// 펼친 상태와 화면 위치를 유지한 채 새 분석 결과로 바꾼다.
async function refresh(d) {
  const top = D.tops[topIdx].n, st = S, v = { ...V }; setDesign(d);
  const t = d.tops.findIndex(x => x.n === top); topIdx = Math.max(0, t); $('topSel').value = topIdx; resetState();
  if (t < 0) return start();
  S = st; await relayout(); V = v; $('side').hidden = true; draw(); syncTree();
}

/* ---------- 폴더 열기 ---------- */
let curDir = '';
async function browse(p) {
  try {
    const r = await api('/api/browse?path=' + encodeURIComponent(p)); curDir = r.path; $('path').value = r.path; $('openErr').textContent = '';
    const d = $('dirs'); d.replaceChildren();
    const add = (t, to) => { const x = el('div', '', t); x.onclick = () => browse(to); d.append(x); };
    if (r.parent != null) add('.. (parent folder)', r.parent);
    const base = r.path === '/' ? '' : r.path.replace(/\/$/, '') + '/';
    r.dirs.forEach(n => add(n + '/', r.path === '/' && /^[A-Z]:\/$/.test(n) ? n : (base || (/^[A-Z]:/.test(n) ? '' : '/')) + n));
    if (r.rtl) d.append(el('div', 'dim', `${r.rtl} Verilog files in this folder`));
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
  const b = $('bAnalyze'); b.disabled = true; b.textContent = 'Analyzing…'; $('openErr').textContent = '';
  try {
    const q = new URLSearchParams({ root: $('path').value, excludes: $('oEx').value, defines: $('oDef').value, incs: $('oInc').value, filelists: $('oF').value, top: $('oTop').value.trim(), single: $('oSingle').checked ? '1' : '0' });
    const d = await api('/api/open', { method: 'POST', body: q.toString() }); lastOpen = q.toString(); $('dlgOpen').close(); await load(d);
  } catch (e) { $('openErr').textContent = e.message; }
  b.disabled = false; b.textContent = 'Analyze this folder';
};

let badFiles = new Set();
function setDesign(d) {
  D = d; mods = new Map(); modNow.clear(); badFiles = new Set(d.problems.map(p => p[0]));
  const s = $('topSel'); s.replaceChildren(); s.hidden = false;
  d.tops.forEach((t, i) => { const o = el('option', '', `${t.n} (${full(d.modules[t.m].ti)} inst.)`); o.value = i; s.append(o); });
  const bb = d.modules.filter(m => m.k === 'b' && m.use).length, n = d.errors + d.dups.length + bb;
  $('bIssues').hidden = !n; $('bIssues').textContent = `Messages ${full(n)}`;
  $('bCdc').hidden = !d.cdcTotal; $('bCdc').textContent = 'CDC';
  document.title = d.tops[0].n + ' - ' + appName;
}
async function load(d) {
  setDesign(d); topIdx = 0; root = null; treeOpen.clear(); $('side').hidden = true; resetState();
  views = (await store(viewKey()).catch(() => null)) || []; drawViews();
  loadHidden(await store('ports:' + D.root).catch(() => null)); hideV++;
  await start(); syncPorts();
}
async function rankDomains() {
  const kind = DOM[O.color] ? O.color : 'clk', top = D.tops[topIdx], md = await getMod(top.m), t = new Map();
  md[DOM[kind][0]].forEach(([, , b], i) => { const n = domName(top.n, md, i, kind); t.set(n, (t.get(n) || 0) + b); });
  bare = t.get(NORST) || 0; t.delete(NORST);
  domains = [...t].filter(x => x[1]).sort((a, b) => b[1] - a[1]);
}
const start = () => busy('Laying out…', async () => { const t = D.tops[topIdx].n; S.open.add(t); treeOpen.add(t); await relayout(); syncTree(); fit(); arranged(); });
$('topSel').onchange = e => { topIdx = +e.target.value; root = null; $('side').hidden = true; resetState(); start(); };
$('bFit').onclick = fit;
$('bWires').onclick = () => { const c = document.querySelector('[data-o=brief]'); c.checked = !c.checked; c.dispatchEvent(new Event('change')); };
$('bFold').onclick = () => { if (!D) return; resetState(); start(); };
$('bMore').onclick = () => root && busy('Laying out…', async () => {
  const add = [], walk = L => L.boxes.forEach(b => b.inner ? walk(b.inner) : !b.b.stack && D.modules[b.b.mod].kids.length && add.push(b.b.path)); walk(root);
  if (add.length > 150) throw new Error(`Expanding ${add.length} blocks at once is too large. Use + on the blocks you need`);
  add.forEach(p => S.open.add(p)); await relayout(); fit();
});
const syncOptions = () => { if (O.color === 'mod') O.color = 'type'; document.querySelectorAll('[data-o]').forEach(c => { c.checked = O[c.dataset.o]; }); $('color').value = O.color; $('editor').value = O.editor || ''; theme(); };
document.querySelectorAll('[data-o]').forEach(c => {
  c.onchange = () => { const k = c.dataset.o; O[k] = c.checked; saveOptions(); theme(); if (root && k !== 'dark' && k !== 'auto') busy('Laying out…', async () => { await relayout(); fit(); }); };
});
$('editor').onchange = e => { O.editor = e.target.value; saveOptions(); };
$('color').onchange = async e => { O.color = e.target.value; saveOptions(); if (D) await rankDomains(); legend(); draw(); };
document.addEventListener('pointerdown', e => { for (const id of ['opts', 'views', 'exp', 'ports']) if (!$(id).contains(e.target)) $(id).open = false; });
function theme() { $('bWires').textContent = O.brief ? 'Show all wires' : 'Main flow'; $('bWires').hidden = !O.simple; C = O.dark ? DARK : LIGHT; document.documentElement.classList.toggle('dark', O.dark); legend(); draw(); }

theme();
(async () => {
  try {
    const s = await api('/api/state');
    appName = document.title = document.querySelector('.logo').textContent = s.app;
    Object.assign(O, await store('options').catch(() => null) || {}); syncOptions(); poll();
    if (s.design) {
      const o = s.options; lastOpen = new URLSearchParams({ root: o.root, excludes: split(o.excludes), defines: split(o.defines), incs: split(o.incs), filelists: split(o.filelists), top: o.top, single: o.single ? '1' : '0' }).toString(); curDir = s.options.root; openDialogFill(s.options); await load(s.design); }
    else { openDialog(s.options); if (s.error) $('openErr').textContent = s.error; }
  } catch (e) { $('busy').textContent = 'Error: ' + e.message + ' (reopen the address shown in the program window)'; $('busy').hidden = false; }
})();
function openDialogFill(o) { $('oEx').value = split(o.excludes); $('oDef').value = split(o.defines); $('oInc').value = split(o.incs); $('oF').value = split(o.filelists); $('oTop').value = o.top || ''; $('oSingle').checked = o.single; }
