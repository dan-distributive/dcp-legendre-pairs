#!/usr/bin/env node
/* @file server.js  Relay for the LP(153) search: plan, reservations, results, map, leaderboard and pool.
 * @author Dan Desjardins (with Claude)
 * @date 2026-10-22
 *
 * Coordinator for the LP(153) search: hands out disjoint reservations of plan slices to visitors who deploy
 * from their own DCP wallet, takes the slice results their workers POST (job.setResultStorage: form fields
 * elementType, element, content = the work function's JSON result, plus the job's token), and serves the map.
 *
 * Same HTTP API as the 117 relay so the page works unchanged in shape. Differences: one side ("A") carries
 * every slice, since a slice already covers both rows; a patch is PATCH slices (1 by default) in plan order,
 * so a class's slices are neighbours on the map; results are counts plus any pairs, kept as JSON lines.
 * recA / recB are the lift survivors of the a and b rows (a slice's larger family counts the lifts inside
 * the window, its smaller family all PSD survivors).
 *
 * MODE=census (2026-11-17): after Blackthorn closed the symmetric families (Zenodo 23679164), the relay serves the
 * parent census instead (planc.js, lp9c-work.js). A result carries the slice's high-side records (base64, 16 bytes
 * each); they are appended to records/XX.bin by the top byte of the key, and joined offline with `lp9c join`.
 *
 * Storage under DATA_DIR: A/slices.jsonl, A/errors.jsonl, pairs.jsonl, reservations.jsonl, logos/, records/ (census).
 * Env: PORT (8080), DATA_DIR, TOKEN (required), RELAY_ID, MODE (lift | census), P (17), REPS (../reps17.txt), PATCH (1),
 *      MAX_PATCHES (2048), POOL_RATE (0.05), COST_PER_SLICE (1.74), RESERVE_TTL, WORK_TTL.
 */
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), qs = require("querystring"), crypto = require("crypto");
const { plan } = require("../plan9p.js");
const { planc } = require("../planc.js");
const CENSUS = process.env.MODE === "census";

const PORT = +(process.env.PORT || 8080), DATA = process.env.DATA_DIR || path.join(__dirname, "data");
const TOKEN = process.env.TOKEN, RELAY_ID = process.env.RELAY_ID || "relay-1", MAX_BODY = (CENSUS ? 256 : 4) << 20;   // census: dense slices carry up to ~3M records (66 MB as base64)
const P = +(process.env.P || 17), LEN = 9 * P, PATCH = +(process.env.PATCH || 1);
const MAX_PATCHES = +(process.env.MAX_PATCHES || 2048);   // per reservation: the 117 relay's 64 patches of 32 slices
const POOL_RATE = +(process.env.POOL_RATE || 0.05), COST_PER_SLICE = +(process.env.COST_PER_SLICE || 1.74);
if (!TOKEN) { console.error("set TOKEN"); process.exit(2); }
fs.mkdirSync(path.join(DATA, "A"), { recursive: true });

/* ---------- the plan ---------- */
const PLAN = CENSUS ? planc(P) : plan(P, process.env.REPS || path.join(__dirname, "..", `reps${P}.txt`));
const byId = new Map(PLAN.map(s => [s.id, s]));
const totalStates = PLAN.reduce((a, s) => a + s.states, 0), totalSlices = PLAN.length, totalPatches = Math.ceil(totalSlices / PATCH);
console.log(`plan p=${P}: ${totalSlices} slices, ${totalStates.toExponential(3)} states, ${totalPatches} patches of ${PATCH}`);
const sliceOut = (s) => CENSUS ? { n: s.n, p: s.p, kind: s.kind, lo: s.lo, hi: s.hi, from: s.from, to: s.to } : { n: s.n, cls: s.cls, p: s.p, X: s.X, Y: s.Y, top: s.top };
const slicesFor = (from, count) => PLAN.slice(from, from + count).map(sliceOut);
/* the browser deploys this: the work function wrapped so its result carries the slice number back */
const WORK_SRC = fs.readFileSync(path.join(__dirname, "..", CENSUS ? "lp9c-work.js" : "lp9p-work.js"), "utf8").replace(/^if \(typeof module[^\n]*\n?/m, "");
/* mode "gpu" walks on WebGPU when the worker has it, else the CPU (the result says which) */
const WORKFN = CENSUS ? `async function lp153Slice(slice, L, mode) {
${WORK_SRC}
  let device = null;
  if (mode === "gpu") try { const ad = typeof navigator !== "undefined" && navigator.gpu && await navigator.gpu.requestAdapter(); if (ad) device = await ad.requestDevice(); } catch (e) { device = null; }
  let r;
  try { r = await lp9cWork(slice, { device }); }
  catch (e) { if (!device) throw e; r = await lp9cWork(slice, {}); r.gpuError = String(e && e.message || e).slice(0, 200); }
  r.n = slice.n; r.side = "A"; return r;
}` : `async function lp153Slice(slice, L, mode) {
${WORK_SRC}
  let device = null;
  if (mode === "gpu") try { const ad = typeof navigator !== "undefined" && navigator.gpu && await navigator.gpu.requestAdapter(); if (ad) device = await ad.requestDevice(); } catch (e) { device = null; }
  let r;
  try { r = await lp9pWork(slice, { device }); }
  catch (e) { if (!device) throw e; r = await lp9pWork(slice, {}); r.gpuError = String(e && e.message || e).slice(0, 200); }
  r.n = slice.n; r.side = "A"; return r;
}`;

/* ---------- state ---------- */
const state = { started: Date.now(), reservations: [] };
const S = { done: new Map(), states: 0, recA: 0, recB: 0, errors: 0, duplicates: 0, recent: [] };   // done: n -> {recA, recB, ts}
const patch = { done: new Map(), recA: new Map(), recB: new Map(), owner: new Map() };   // patch k -> value; owner: k -> reservation
const slicesPath = path.join(DATA, "A", "slices.jsonl"), resPath = path.join(DATA, "reservations.jsonl"), pairsPath = path.join(DATA, "pairs.jsonl");
const counts = (s, r) => CENSUS ? { recA: r.kept, recB: 0 } : s.bigIsA ? { recA: r.passBig, recB: r.survSmall } : { recA: r.survSmall, recB: r.passBig };
const recDir = path.join(DATA, "records"); if (CENSUS) fs.mkdirSync(recDir, { recursive: true });
/* census records: 16 bytes each (key lo, key hi, outer, inner); bucket = top byte of the key */
function storeRecords(b64, kept) {
  const buf = Buffer.from(String(b64 || ""), "base64");
  if (buf.length !== 16 * kept) throw Object.assign(new Error(`records: ${buf.length} bytes for ${kept} records`), { code: 400 });
  const by = new Map();
  for (let i = 0; i < buf.length; i += 16) { const k = buf[i + 7]; if (!by.has(k)) by.set(k, []); by.get(k).push(buf.subarray(i, i + 16)); }
  for (const [k, list] of by) fs.appendFileSync(path.join(recDir, k.toString(16).padStart(2, "0") + ".bin"), Buffer.concat(list));
}
function account(meta) {
  const k = Math.floor(meta.n / PATCH);
  S.done.set(meta.n, meta); S.states += meta.states; S.recA += meta.recA; S.recB += meta.recB;
  patch.done.set(k, (patch.done.get(k) || 0) + 1); patch.recA.set(k, (patch.recA.get(k) || 0) + meta.recA); patch.recB.set(k, (patch.recB.get(k) || 0) + meta.recB);
  return k;
}
if (fs.existsSync(slicesPath)) for (const line of fs.readFileSync(slicesPath, "utf8").split("\n")) if (line) { const j = JSON.parse(line); if (!S.done.has(j.n)) account(j); }
const patchCount = (k) => Math.max(0, Math.min(PATCH, totalSlices - k * PATCH));
const patchComplete = (k) => (patch.done.get(k) || 0) >= patchCount(k);

/* ---------- layout and pyramid (as the 117 relay) ---------- */
let SQ = 1; while (4 * SQ * SQ <= Math.max(1, totalPatches) / 8) SQ *= 2;
const NSQ = Math.max(1, Math.ceil(totalPatches / (SQ * SQ))), ROWS = Math.max(1, Math.round(Math.sqrt(NSQ / 2))), COLS = Math.ceil(NSQ / ROWS);
const GRID_W = COLS * SQ, GRID_H = ROWS * SQ;
console.log(`layout: ${COLS} x ${ROWS} squares of ${SQ}, grid ${GRID_W} x ${GRID_H}`);
const FIELDS = ["doneA", "doneB", "recA", "recB", "reserved", "working"];
const pyr = [];
const pyrLevels = () => { let n = COLS * ROWS * SQ * SQ, j = 1; while (n > 1) { n = Math.ceil(n / 4); j++; } return j; };
function pyrAdd(k, field, delta) {
  for (let j = 0, idx = k; j < pyr.length; j++, idx = Math.floor(idx / 4)) { let e = pyr[j].get(idx); if (!e) { e = { doneA: 0, doneB: 0, recA: 0, recB: 0, reserved: 0, working: 0 }; pyr[j].set(idx, e); } e[field] += delta; }
}
const pending = new Map();   // patch -> 1 reserved, 2 reserved and working
function squareLive(k) { const r = patch.owner.get(k); return !r || r.released || patchComplete(k) ? null : r; }
function syncPending(k) {
  if (k >= totalPatches || !pyr.length) return;
  const r = squareLive(k), want = r ? (r.job ? 2 : 1) : 0, have = pending.get(k) || 0; if (want === have) return;
  pyrAdd(k, "reserved", (want > 0) - (have > 0)); pyrAdd(k, "working", (want > 1) - (have > 1));
  if (want) pending.set(k, want); else pending.delete(k);
}
function buildPyramid() {
  pyr.length = 0; const L = pyrLevels(); for (let j = 0; j < L; j++) pyr.push(new Map());
  for (const [k, d] of patch.done) { pyrAdd(k, "doneA", d); pyrAdd(k, "recA", patch.recA.get(k) || 0); pyrAdd(k, "recB", patch.recB.get(k) || 0); }
  pending.clear(); for (const k of patch.owner.keys()) syncPending(k);
}
function rotH(n, x, y, rx, ry) { if (ry === 0) { if (rx === 1) { x = n - 1 - x; y = n - 1 - y; } return [y, x]; } return [x, y]; }
function xy2d(n, x, y) { let d = 0; for (let s = n / 2; s >= 1; s /= 2) { const rx = (x & s) > 0 ? 1 : 0, ry = (y & s) > 0 ? 1 : 0; d += s * s * ((3 * rx) ^ ry); [x, y] = rotH(n, x, y, rx, ry); } return d; }
function xy2dTwo(x, y) { const q = Math.floor(y / SQ) * COLS + Math.floor(x / SQ); return q * SQ * SQ + xy2d(SQ, x % SQ, y % SQ); }

/* ---------- reservations ---------- */
const RESERVE_TTL = +(process.env.RESERVE_TTL || 10 * 60 * 1000), WORK_TTL = +(process.env.WORK_TTL || 3600 * 1000);
const ownerKey = (r) => r.payer || r.who || r.id;
const lastActivity = (r) => Math.max(r.jobAt || r.ts, r.lastResultAt || 0);
const patchesOf = (r) => { const ks = new Set(); for (const g of r.ranges.A) for (let n = g.from; n < g.from + g.count; n += PATCH) ks.add(Math.floor(n / PATCH)); return ks; };
const inRanges = (r, n) => r.ranges.A.some(g => n >= g.from && n < g.from + g.count);
function indexReservation(r) { for (const k of patchesOf(r)) { if (r.released && !patchComplete(k)) continue; patch.owner.set(k, r); syncPending(k); } }
function updateReservation(r, fields) { Object.assign(r, fields); ownerLogos.clear(); fs.appendFileSync(resPath, JSON.stringify({ id: r.id, update: fields }) + "\n"); }
function releaseReservation(r, reason) {
  if (r.released) return;
  for (const k of patchesOf(r)) if (patch.owner.get(k) === r && !patchComplete(k)) patch.owner.delete(k);
  updateReservation(r, { released: true, releasedWhy: reason || "" });
  for (const k of patchesOf(r)) syncPending(k);
}
function reviveReservation(r) {
  updateReservation(r, { released: false, releasedWhy: "" });
  for (const k of patchesOf(r)) { const o = patch.owner.get(k); if (!o || o === r) patch.owner.set(k, r); syncPending(k); }
  console.log(`revived reservation ${r.id} (${r.who || "anonymous"}, job ${r.job}): results arrived after a stale release`);
}
function sweep() {
  const now = Date.now();
  for (const r of state.reservations) {
    if (r.released) continue;
    if (!r.job && now - r.ts > RESERVE_TTL) { releaseReservation(r, "unpaid"); console.log(`released unpaid reservation ${r.id} (${r.who || "anonymous"})`); continue; }
    if (r.job && now - lastActivity(r) > WORK_TTL && [...patchesOf(r)].some(k => !patchComplete(k))) { releaseReservation(r, "stale"); console.log(`released stale reservation ${r.id} (${r.who || "anonymous"}, job ${r.job})`); }
  }
}
if (fs.existsSync(resPath)) for (const line of fs.readFileSync(resPath, "utf8").split("\n")) if (line) {
  const r = JSON.parse(line);
  if (r.update) { const x = state.reservations.find(q => q.id === r.id); if (x) Object.assign(x, r.update); continue; }
  state.reservations.push(r);
}
const reservationFor = (n) => { const r = patch.owner.get(Math.floor(n / PATCH)); return r && inRanges(r, n) ? r : state.reservations.find(q => inRanges(q, n)); };
for (const r of state.reservations) indexReservation(r);
for (const [n, m] of S.done) { const r = reservationFor(n); if (r && m.ts > (r.lastResultAt || 0)) r.lastResultAt = m.ts; }
const ownerLogos = new Map();
buildPyramid();
setInterval(sweep, 60000).unref(); setTimeout(sweep, 1000).unref();

function reserve(j) {
  const who = String(j.who || "").slice(0, 60);
  const ks = j.patches !== undefined ? [...new Set(j.patches.map(Number))].sort((a, b) => a - b) : j.patch !== undefined ? [+j.patch] : null;
  if (!ks || !ks.length || ks.length > (j.token === TOKEN ? 20000 : MAX_PATCHES)) throw Object.assign(new Error(`choose 1 to ${MAX_PATCHES} patches`), { code: 400 });
  for (const k of ks) {
    if (!(Number.isInteger(k) && k >= 0 && k < totalPatches)) throw Object.assign(new Error("no such patch " + k), { code: 404 });
    if (patch.owner.has(k)) throw Object.assign(new Error(`patch ${k} already taken`), { code: 409 });
  }
  const r = { id: crypto.randomBytes(5).toString("hex"), side: "A", ranges: { A: ks.map(k => ({ from: k * PATCH, count: patchCount(k) })) }, token: crypto.randomBytes(12).toString("hex"), ts: Date.now(), who };
  if (j.job) Object.assign(r, { job: String(j.job).slice(0, 64), jobAt: Date.now() });   // operator reservations (TOKEN) for work already deployed
  if (j.payer) r.payer = String(j.payer).slice(0, 64);
  state.reservations.push(r); indexReservation(r); fs.appendFileSync(resPath, JSON.stringify(r) + "\n");
  const slices = r.ranges.A.flatMap(g => slicesFor(g.from, g.count)).filter(s => !S.done.has(s.n));
  return { id: r.id, side: "A", ranges: r.ranges, token: r.token, slices, patch: ks[0], patches: ks };
}

/* ---------- results ---------- */
/* a reported pair is kept only if it is one: lengths 153, entries +-1, PAF_a(s) + PAF_b(s) = -2 for every s != 0 */
function isPair(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== LEN || b.length !== LEN || /[^+-]/.test(a + b)) return false;
  const x = Array.from(a, c => c === "+" ? 1 : -1), y = Array.from(b, c => c === "+" ? 1 : -1);
  for (let s = 1; s < LEN; s++) { let t = 0; for (let i = 0; i < LEN; i++) t += x[i] * x[(i + s) % LEN] + y[i] * y[(i + s) % LEN]; if (t !== -2) return false; }
  return true;
}
function store(res, extra, owner) {
  const s = PLAN[res.n];
  if (!s) throw Object.assign(new Error("no such slice " + res.n), { code: 400 });
  if (CENSUS ? (res.from !== s.from || res.to !== s.to || res.kind !== s.kind || res.p !== s.p) : (res.cls !== s.cls || JSON.stringify(res.top) !== JSON.stringify(s.top)))
    throw Object.assign(new Error(`result does not match slice ${res.n}`), { code: 400 });
  if (S.done.has(res.n)) { S.duplicates++; return "duplicate"; }
  const num = (v) => Math.max(0, Math.floor(+v || 0));
  if (CENSUS) {
    const c = { kept: num(res.kept), outers: num(res.outers), leaves: num(res.leaves), psd: num(res.psd) };
    if (!res.imported) storeRecords(res.recs, c.kept);
    const meta = Object.assign({ n: res.n, id: s.id, from: s.from, to: s.to, states: s.states }, c, counts(s, c), { pairs: 0, gpu: !!res.gpu, relay: RELAY_ID, ts: Date.now() }, extra || {});
    if (res.gpuError) meta.gpuError = String(res.gpuError).slice(0, 200);
    fs.appendFileSync(slicesPath, JSON.stringify(meta) + "\n");
    const k = account(meta), own = owner || reservationFor(res.n);
    if (own) { own.lastResultAt = meta.ts; if (own.released && own.releasedWhy === "stale") reviveReservation(own); }
    if (k < totalPatches && pyr.length) { pyrAdd(k, "doneA", 1); pyrAdd(k, "recA", meta.recA); }
    syncPending(k);
    if (!meta.imported) S.recent.push({ ts: meta.ts, states: meta.states, count: meta.recA }); if (S.recent.length > 1000) S.recent.shift();
    return "stored";
  }
  const r = { statesSmall: num(res.statesSmall), statesBig: num(res.statesBig), survSmall: num(res.survSmall), passBig: num(res.passBig) };
  const found = (Array.isArray(res.pairs) ? res.pairs : []).slice(0, 100);
  const good = found.filter(p => p && isPair(p.a, p.b)), bad = found.length - good.length;
  const meta = Object.assign({ n: res.n, id: s.id, cls: s.cls, top: s.top, states: r.statesSmall + r.statesBig }, r, counts(s, r), { pairs: good.length, gpu: !!res.gpu, relay: RELAY_ID, ts: Date.now() }, extra || {});
  if (bad) meta.badPairs = bad;
  fs.appendFileSync(slicesPath, JSON.stringify(meta) + "\n");
  const k = account(meta);
  const own = owner || reservationFor(res.n);
  for (const p of good) {
    fs.appendFileSync(pairsPath, JSON.stringify({ A: p.a, B: p.b, sliceA: res.n, sliceB: res.n, cls: s.cls, id: s.id, who: own ? own.who || "" : "", payer: own ? own.payer || "" : "", job: own ? own.job || "" : "", ts: meta.ts }) + "\n");
    console.log(`*** LEGENDRE PAIR in slice ${res.n} (${s.id}) ***\nA ${p.a}\nB ${p.b}`);
  }
  if (own) { own.lastResultAt = meta.ts; if (own.released && own.releasedWhy === "stale") reviveReservation(own); }
  if (k < totalPatches && pyr.length) { pyrAdd(k, "doneA", 1); pyrAdd(k, "recA", meta.recA); pyrAdd(k, "recB", meta.recB); }
  syncPending(k);
  if (!meta.imported) S.recent.push({ ts: meta.ts, states: meta.states, count: meta.recA + meta.recB }); if (S.recent.length > 1000) S.recent.shift();
  return "stored";
}
function rate() {
  const now = Date.now(), win = S.recent.filter(r => now - r.ts < 600000), secs = win.length ? Math.max(60, (now - win[0].ts) / 1000) : 1;
  return { slicesPer10min: win.length, recordsPerSec: +(win.reduce((a, r) => a + r.count, 0) / secs).toFixed(1), statesPerSec: +(win.reduce((a, r) => a + r.states, 0) / secs).toExponential(2) };
}

/* ---------- logos (same rules as the 117 relay) ---------- */
function checkSvg(text) {
  text = text.replace(/^﻿/, "").replace(/<\?xml[^>]*\?>/, "").trim();
  const flat = text.replace(/\s+/g, "").toLowerCase();
  const bad = [[/<!(doctype|entity)/i, "DTD or entity"], [/&#|&(?!(amp|lt|gt|quot|apos);)[a-z]+;/i, "character references"], [/<script/i, "script"], [/<foreignobject/i, "foreignObject"],
    [/<(iframe|embed|object|audio|video|link|meta|html|body)\b/i, "embedded HTML"], [/\son[a-z]+\s*=/i, "event handler"], [/@import/i, "@import"]];
  for (const [re, why] of bad) if (re.test(text)) throw new Error(why);
  if (/javascript:|vbscript:|data:text/.test(flat)) throw new Error("script URL");
  for (const m of text.matchAll(/(?:href|src)\s*=\s*["']([^"']*)["']/gi)) if (!/^(#|data:image\/(png|jpeg);base64,)/i.test(m[1].trim())) throw new Error("external reference");
  for (const m of text.matchAll(/url\(\s*["']?([^)"']*)/gi)) if (!/^(#|data:image\/(png|jpeg);base64,)/i.test(m[1].trim())) throw new Error("external url()");
  const root = /^<svg\b[^>]*>/i.exec(text); if (!root) throw new Error("not an svg document");
  let tag = root[0];
  if (!/\swidth\s*=/i.test(tag) || !/\sheight\s*=/i.test(tag)) {
    const vb = /viewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i.exec(tag); if (!vb) throw new Error("needs width/height or a viewBox");
    tag = tag.replace(/\s(width|height)\s*=\s*["'][^"']*["']/gi, "").replace(/^<svg\b/i, `<svg width="${+vb[1]}" height="${+vb[2]}"`);
  }
  return tag + text.slice(root[0].length);
}
function ownerLogo(rr) {
  const key = ownerKey(rr); if (ownerLogos.has(key)) return ownerLogos.get(key); let best = null;
  for (const r of state.reservations) if (r.logo && ownerKey(r) === key && (!best || (r.logo === "svg") > (best.logo === "svg") || ((r.logo === "svg") === (best.logo === "svg") && r.ts > best.ts))) best = r;
  const v = best ? `${best.id}.${best.logo}` : ""; ownerLogos.set(key, v); return v;
}

/* ---------- map, patch info, leaderboard, pool ---------- */
function viewCells(x, y, w, h, cell) {
  let j = 0; while ((1 << j) < cell) j++; cell = 1 << j; j = Math.min(j, pyr.length - 1);
  x = Math.floor(x / cell) * cell; y = Math.floor(y / cell) * cell;
  const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
  if (!(cols > 0 && rows > 0 && cols * rows <= 1 << 20)) throw Object.assign(new Error("view too large"), { code: 400 });
  const out = { x, y, cell, cols, rows, S: SQ, squaresX: COLS, squaresY: ROWS, gridW: GRID_W, gridH: GRID_H, patches: totalPatches };
  for (const f of FIELDS) out[f] = new Array(cols * rows).fill(0);
  out.cap = new Array(cols * rows).fill(0);
  if (cell === 1) { out.owner = new Array(cols * rows).fill(""); out.logo = new Array(cols * rows).fill(""); out.active = new Array(cols * rows).fill(0); }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const cx = x + c * cell, cy = y + r * cell; if (cx < 0 || cy < 0 || cx >= GRID_W || cy >= GRID_H) continue;
    const d0 = Math.floor(xy2dTwo(cx, cy) / (cell * cell)); if (d0 * cell * cell >= totalPatches) continue;
    const i = r * cols + c, e = pyr[j].get(d0); if (e) for (const f of FIELDS) out[f][i] = e[f];
    out.cap[i] = Math.max(0, Math.min((d0 + 1) * cell * cell * PATCH, totalSlices) - d0 * cell * cell * PATCH);
    if (cell === 1) { const rr = patch.owner.get(d0); if (rr) { out.owner[i] = ownerKey(rr); out.logo[i] = ownerLogo(rr); out.active[i] = squareLive(d0) ? 1 : 0; } }
  }
  return out;
}
function patchInfo(k) {
  const from = k * PATCH, count = patchCount(k), s = PLAN[from];
  const info = { patch: k, patchSize: PATCH, sides: { A: { from, count, done: patch.done.get(k) || 0, records: (patch.recA.get(k) || 0) + (patch.recB.get(k) || 0), recA: patch.recA.get(k) || 0, recB: patch.recB.get(k) || 0 } } };
  if (s) info.slice = CENSUS ? { id: s.id, from: s.from, to: s.to, outers: s.outers, states: s.states } : { id: s.id, cls: s.cls, states: s.states };
  const r = patch.owner.get(k);
  if (r) info.reservation = { id: r.id, who: r.who || "", payer: r.payer || "", job: r.job || "", ts: r.ts, logo: r.logo ? `${r.id}.${r.logo}` : "" };
  return info;
}
function pairs() { return fs.existsSync(pairsPath) ? fs.readFileSync(pairsPath, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : []; }
function leaderboard() {
  const by = new Map();
  const bucket = (r) => {
    const key = ownerKey(r); if (!by.has(key)) by.set(key, { name: "", payer: r.payer || "", slices: 0, recordsA: 0, recordsB: 0, pairs: 0, patches: 0, ks: new Set(), ts: 0 });
    const e = by.get(key); if (r.who && r.ts >= e.ts) { e.name = r.who; e.ts = r.ts; } return e;
  };
  for (const [k, n] of patch.done) { const r = patch.owner.get(k); if (!r) continue; const e = bucket(r); e.slices += n; e.recordsA += patch.recA.get(k) || 0; e.recordsB += patch.recB.get(k) || 0; e.ks.add(k); }
  for (const r of state.reservations) if (r.who) bucket(r);
  for (const p of pairs()) { const r = patch.owner.get(Math.floor(p.sliceA / PATCH)); if (r) bucket(r).pairs++; }
  const rows = [...by.values()].filter(e => e.slices || e.pairs).map(({ ks, ts, ...e }) => Object.assign(e, { patches: ks.size }));
  return { topA: rows.slice().sort((a, b) => b.recordsA - a.recordsA).slice(0, 20), topB: rows.slice().sort((a, b) => b.recordsB - a.recordsB).slice(0, 20), explorers: rows.length };
}
function pool() {
  let spent = 0, priced = 0;
  for (const r of state.reservations) { if (r.price === undefined) continue; let done = 0; for (const g of r.ranges.A) for (let n = g.from; n < g.from + g.count; n++) if (S.done.has(n)) done++; spent += done * r.price; priced += done; }
  spent += (S.done.size - priced) * COST_PER_SLICE;
  const total = spent * POOL_RATE, schedule = [];
  for (let i = 0, share = 0.5; i < 6; i++, share /= 2) schedule.push({ pair: i + 1, share });
  const found = pairs().length, paid = [];
  for (let i = 0; i < found && i < schedule.length; i++) paid.push({ pair: i + 1, amount: total * schedule[i].share });
  return { rate: POOL_RATE, costPerSlice: COST_PER_SLICE, slicesPaid: S.done.size, slicesPriced: priced, creditsDeployed: spent, pool: total, schedule, pairsFound: found, awards: paid, remaining: total - paid.reduce((a, x) => a + x.amount, 0) };
}
function status() {
  return { relay: RELAY_ID, len: LEN, p: P, mode: CENSUS ? "census" : "lift", capacity: { accepting: true }, uptimeSec: Math.round((Date.now() - state.started) / 1000), patchSize: PATCH, patches: totalPatches, maxPatches: MAX_PATCHES,
    S: SQ, squaresX: COLS, squaresY: ROWS, gridW: GRID_W, gridH: GRID_H,
    sides: { A: { slices: S.done.size, records: S.recA + S.recB, recA: S.recA, recB: S.recB, states: S.states, errors: S.errors, duplicates: S.duplicates, rate: rate() } },
    controller: {}, oracle: { A: { total: totalSlices, totalStates } }, reservations: state.reservations.length };
}

/* ---------- http ---------- */
function handle(req, res) {
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
  const send = (code, obj) => { res.writeHead(code, Object.assign({ "Content-Type": "application/json" }, cors)); res.end(JSON.stringify(obj)); };
  const url = new URL(req.url, "http://x"), q = url.searchParams;
  const body = (cb) => { const chunks = []; let size = 0; req.on("data", c => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); }); req.on("end", () => { try { cb(Buffer.concat(chunks).toString("utf8")); } catch (e) { send(e.code || 400, { error: e.message }); } }); };
  if (req.method === "OPTIONS") return send(204, {});
  if (req.method === "GET") {
    switch (url.pathname) {
      case "/health": return send(200, { ok: true, relay: RELAY_ID });
      case "/status": return send(200, status());
      case "/view": return send(200, viewCells(+(q.get("x") || 0), +(q.get("y") || 0), +(q.get("w") || GRID_W), +(q.get("h") || GRID_H), +(q.get("cell") || 1)));
      case "/patch": return send(200, patchInfo(+(q.get("k") || 0)));
      case "/leaderboard": return send(200, leaderboard());
      case "/pool": return send(200, pool());
      case "/pairs": { const all = pairs(); return send(200, { count: all.length, latest: all.slice(-5) }); }
      case "/free": {   // the first patches from `from` that nobody holds and that are not finished
        const want = Math.min(20000, +(q.get("count") || 100)), out = [];
        for (let k = +(q.get("from") || 0); k < totalPatches && out.length < want; k++) if (!patch.owner.has(k) && !patchComplete(k)) out.push(k);
        return send(200, { patches: out });
      }
      case "/completed": { const since = +(q.get("since") || 0); return send(200, { completed: [...S.done.keys()].filter(n => n >= since).sort((a, b) => a - b) }); }
      case "/reservations": return send(200, { reservations: state.reservations.slice(-200).map(r => ({ id: r.id, ranges: r.ranges, job: r.job || null, payer: r.payer || "", ts: r.ts, who: r.who || "", logo: !!r.logo, released: !!r.released, lastActivity: lastActivity(r) })) });
      case "/slices": { const from = +(q.get("from") || 0); return send(200, { total: totalSlices, slices: slicesFor(from, Math.min(10000, +(q.get("count") || 1))) }); }
      case "/plan": return send(200, { patchSize: PATCH, mode: CENSUS ? "census" : "lift", states: PLAN.map(s => s.states), cls: PLAN.map(s => CENSUS ? 0 : s.cls) });   // fetched once by the page, for estimates and tips
      case "/workfn": res.writeHead(200, Object.assign({ "Content-Type": "application/javascript" }, cors)); return res.end(WORKFN);
      case "/logo": { const id = (q.get("id") || "").split(/[^a-z0-9]/i)[0], r = state.reservations.find(x => x.id === id); if (!r || !r.logo) return send(404, { error: "no logo" });
        const f = path.join(DATA, "logos", id + "." + r.logo); if (!fs.existsSync(f)) return send(404, { error: "no logo" });
        res.writeHead(200, Object.assign({ "Content-Type": r.logo === "svg" ? "image/svg+xml" : "image/" + r.logo, "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" }, cors)); return res.end(fs.readFileSync(f)); }
    }
    return send(404, { error: "not found" });
  }
  if (req.method === "POST") {
    switch (url.pathname) {
      case "/result": return body((text) => {
        const ct = req.headers["content-type"] || "", form = ct.includes("json") ? JSON.parse(text) : qs.parse(text);
        const result = form.error ? null : (typeof form.content === "string" ? JSON.parse(form.content) : form.content);
        let owner = null;
        if (result) {
          result.n = +result.n;
          // A late or repeated copy of a finished slice: say so with 200, since a 4xx here makes the DCP worker drop the result and shut down.
          if (S.done.has(result.n)) { S.duplicates++; return send(200, { stored: false, outcome: "duplicate", n: result.n }); }
          // Released patches can be reserved again, so more than one reservation may cover n; any of their tokens is valid.
          owner = state.reservations.find(r => r.token === form.token && inRanges(r, result.n)) || null;
          if (!owner && form.token !== TOKEN) return send(403, { error: "bad token" });
        }
        else if (!state.reservations.some(r => r.token === form.token) && form.token !== TOKEN) return send(403, { error: "bad token" });
        if (form.error) { S.errors++; fs.appendFileSync(path.join(DATA, "A", "errors.jsonl"), JSON.stringify({ element: form.element, error: String(form.error).slice(0, 2000), ts: Date.now() }) + "\n"); return send(200, { stored: false, error: true }); }
        const outcome = store(result, undefined, owner); return send(200, { stored: outcome === "stored", outcome, n: result.n });
      });
      case "/import": return body((text) => {   // operator: results collected elsewhere (a controller's ledger), one object per line or a JSON array
        const j = JSON.parse(text); if (j.token !== TOKEN) return send(403, { error: "bad token" });
        let stored = 0, dup = 0, skipped = 0;
        for (const row of j.results || []) { const s = byId.get(row.id); if (!s) { skipped++; continue; }
          const o = store(Object.assign({}, row, { n: s.n }), Object.assign({ imported: true }, row.job ? { job: row.job } : {}, row.ts ? { ts: +row.ts } : {})); if (o === "stored") stored++; else dup++; }
        return send(200, { stored, duplicates: dup, skipped });
      });
      case "/reserve": return body((text) => {
        const j = JSON.parse(text || "{}");
        if ((j.job || j.payer) && j.token !== TOKEN) return send(403, { error: "bad token" });
        send(200, reserve(j));
      });
      case "/release": return body((text) => {
        const j = JSON.parse(text), r = state.reservations.find(x => x.id === j.id && (x.token === j.token || j.token === TOKEN)); if (!r) return send(404, { error: "unknown reservation" });
        releaseReservation(r, String(j.reason || "released").slice(0, 40)); return send(200, { ok: true, released: r.id });
      });
      case "/logo-check": return body((text) => {
        const m = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/.exec(JSON.parse(text).logo || ""); if (!m) return send(400, { error: "not an SVG data URL" });
        const buf = Buffer.from(m[1], "base64"); if (buf.length > 100 * 1024) return send(400, { error: "logo too large" });
        try { checkSvg(buf.toString("utf8")); } catch (e) { return send(400, { error: "svg rejected: " + e.message }); }
        return send(200, { ok: true });
      });
      case "/reservation": return body((text) => {
        const j = JSON.parse(text), r = state.reservations.find(x => x.id === j.id && x.token === j.token); if (!r) return send(404, { error: "unknown reservation" });
        const fields = {}; if (j.job) fields.job = String(j.job).slice(0, 64); if (j.payer) fields.payer = String(j.payer).slice(0, 64); if (j.price !== undefined && isFinite(+j.price)) fields.price = +j.price;
        if (j.job && !r.job && !r.released) fields.jobAt = Date.now();
        if (j.logo) {
          const m = /^data:image\/(png|jpeg|svg\+xml);base64,([A-Za-z0-9+/=]+)$/.exec(j.logo); if (!m) return send(400, { error: "logo must be a PNG, JPEG or SVG data URL" });
          let buf = Buffer.from(m[2], "base64"); const ext = m[1] === "svg+xml" ? "svg" : m[1];
          if (buf.length > (ext === "svg" ? 100 : 400) * 1024) return send(400, { error: "logo too large" });
          if (ext === "svg") { try { buf = Buffer.from(checkSvg(buf.toString("utf8")), "utf8"); } catch (e) { return send(400, { error: "svg rejected: " + e.message }); } }
          fs.mkdirSync(path.join(DATA, "logos"), { recursive: true }); fs.writeFileSync(path.join(DATA, "logos", r.id + "." + ext), buf); fields.logo = ext;
        }
        updateReservation(r, fields); if (fields.job) for (const k of patchesOf(r)) syncPending(k); return send(200, { ok: true });
      });
    }
  }
  send(404, { error: "not found" });
}
const server = http.createServer((req, res) => {
  try { handle(req, res); }
  catch (e) { if (!res.headersSent) { res.writeHead(e.code || 500, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); res.end(JSON.stringify({ error: e.message })); } }
});
server.listen(PORT, () => console.log(`${RELAY_ID} listening on ${PORT}, data in ${DATA}`));
