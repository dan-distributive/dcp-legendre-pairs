/* LP(9p) stage L as a DCP work function: one slice = one parent class, the whole of its smaller lift
 * family, and a range (fixed top phases) of its larger family. Self-contained (no package): DCP ships
 * the function source to workers. Port of lifts in lp9p.c; see ALGORITHM.md.
 *
 * slice = { cls, p, X, Y, top: [phases of the large family's last free variables] }
 * opts  = { device }: a WebGPU device walks the lifts; without one the CPU does
 * returns  Promise<{ cls, top, statesSmall, statesBig, survSmall, passBig, pairs: [{ a, b }], gpu }>
 *
 * The GPU walk is a superset filter in f32 (bounds widened by SLACK); every hit is decoded and checked
 * again from scratch in f64 against the exact bounds, so both paths give the same counts and pairs.
 */
async function lp9pWork(slice, opts) {
  const device = (opts && opts.device) || null;
  const p = slice.p, L = 9 * p, M = 3 * p, NK = (L - 1) / 2, T = 2 * L + 2;
  const gcd = (a, b) => { while (b) { const t = a % b; a = b; b = t; } return a; };
  let U = 0; for (let u = 2; u < L; u++) if (gcd(u, L) === 1 && u % p === p - 1 && u % 9 === 1) { U = u; break; }
  const VAL = { a: -3, b: -1, c: 1, d: 3 };
  const ks = []; for (let k = 1; k <= NK; k++) if (k % 3) ks.push(k);
  const nk = ks.length, cosT = new Float64Array(L), sinT = new Float64Array(L);
  for (let i = 0; i < L; i++) { cosT[i] = Math.cos(-2 * Math.PI * i / L); sinT[i] = Math.sin(-2 * Math.PI * i / L); }
  const report = (f) => { if (typeof progress === "function") progress(f); };

  /* phase variables of a row: one per orbit {j, uj mod M} of fibers with X_j = +-1 */
  function setup(str) {
    const X = Array.from(str, ch => VAL[ch]), base = new Int8Array(L), rep = [], part = [], q = [], sgn = [], seen = new Uint8Array(M);
    for (let j = 0; j < M; j++) { const s = X[j] > 0 ? 1 : -1; for (let z = 0; z < 3; z++) base[j + M * z] = Math.abs(X[j]) === 3 ? s : X[j]; }
    for (let j = 0; j < M; j++) {
      if (Math.abs(X[j]) !== 1 || seen[j]) continue;
      const uj = (U * j) % L, jp = uj % M; seen[j] = seen[jp] = 1;
      rep.push(j); part.push(jp); q.push(((uj - jp) / M) % 3); sgn.push(X[j]);
    }
    return { base, rep, part, q, sgn, nv: rep.length };
  }
  function build(lf, z) {
    const a = Int8Array.from(lf.base);
    for (let v = 0; v < lf.nv; v++) { a[lf.rep[v] + M * z[v]] = -lf.sgn[v]; if (lf.part[v] !== lf.rep[v]) a[lf.part[v] + M * ((z[v] + lf.q[v]) % 3)] = -lf.sgn[v]; }
    return a;
  }
  function paf(a) { const out = new Int32Array(NK + 1); for (let s = 0; s <= NK; s++) { let t = 0; for (let i = 0; i < L; i++) t += a[i] * a[(i + s) % L]; out[s] = t; } return out; }
  /* two 32-bit hashes of a PAF vector (complement: keyed as -2 - PAF) */
  function key(pv, complement) {
    let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    for (let s = 1; s <= NK; s++) { const v = (complement ? -2 - pv[s] : pv[s]) + 1000003; h1 = Math.imul(h1 ^ v, 16777619) >>> 0; h2 = Math.imul((h2 + v) ^ (h2 >>> 15), 2246822519) >>> 0; }
    return h1 + ":" + h2;
  }
  /* DFT tables: base and per-(variable, phase) terms at the checked frequencies */
  function tables(lf) {
    if (lf.tb) return lf.tb;
    const br = new Float64Array(nk), bi = new Float64Array(nk), tr = new Float64Array(lf.nv * 3 * nk), ti = new Float64Array(lf.nv * 3 * nk);
    for (let f = 0; f < nk; f++) { let sr = 0, si = 0; for (let i = 0; i < L; i++) { const e = (ks[f] * i) % L; sr += lf.base[i] * cosT[e]; si += lf.base[i] * sinT[e]; } br[f] = sr; bi[f] = si; }
    for (let v = 0; v < lf.nv; v++) for (let z = 0; z < 3; z++) for (let f = 0; f < nk; f++) {
      let e = (ks[f] * (lf.rep[v] + M * z)) % L, sr = -2 * lf.sgn[v] * cosT[e], si = -2 * lf.sgn[v] * sinT[e];
      if (lf.part[v] !== lf.rep[v]) { e = (ks[f] * (lf.part[v] + M * ((z + lf.q[v]) % 3))) % L; sr += -2 * lf.sgn[v] * cosT[e]; si += -2 * lf.sgn[v] * sinT[e]; }
      tr[(v * 3 + z) * nk + f] = sr; ti[(v * 3 + z) * nk + f] = si;
    }
    return (lf.tb = { br, bi, tr, ti });
  }
  /* Gray walk over the free variables (fixed ones held at `preset`); visit(z, psd) for lifts inside [lo, hi] */
  function walkCPU(lf, free, preset, lo, hi, visit, progressEvery) {
    const { br, bi, tr, ti } = tables(lf), F = Math.min(8, nk), z = Int8Array.from(preset), dir = new Int8Array(free.length).fill(1);
    const dr = new Float64Array(F), di = new Float64Array(F), psd = new Float64Array(nk);
    for (let f = 0; f < F; f++) { dr[f] = br[f]; di[f] = bi[f]; for (let v = 0; v < lf.nv; v++) { dr[f] += tr[(v * 3 + z[v]) * nk + f]; di[f] += ti[(v * 3 + z[v]) * nk + f]; } }
    let total = 1; for (let i = 0; i < free.length; i++) total *= 3;
    for (let it = 0; it < total; it++) {
      let ok = true;
      for (let f = 0; f < F; f++) { const x = dr[f] * dr[f] + di[f] * di[f]; if (x < lo[f] || x > hi[f]) { ok = false; break; } psd[f] = x; }
      if (ok) for (let f = F; f < nk; f++) {
        let sr = br[f], si = bi[f]; for (let v = 0; v < lf.nv; v++) { sr += tr[(v * 3 + z[v]) * nk + f]; si += ti[(v * 3 + z[v]) * nk + f]; }
        const x = sr * sr + si * si; if (x < lo[f] || x > hi[f]) { ok = false; break; } psd[f] = x;
      }
      if (ok) visit(z, psd);
      if (progressEvery && it % progressEvery === 0 && it) report(Math.min(0.99, it / total));
      let d = 0;
      for (; d < free.length; d++) {
        const v = free[d], o = z[v], w = o + dir[d];
        if (w >= 0 && w <= 2) { for (let f = 0; f < F; f++) { dr[f] += tr[(v * 3 + w) * nk + f] - tr[(v * 3 + o) * nk + f]; di[f] += ti[(v * 3 + w) * nk + f] - ti[(v * 3 + o) * nk + f]; } z[v] = w; break; }
        dir[d] = -dir[d];
      }
      if (d === free.length) break;
    }
    return total;
  }

  /* ---------- WebGPU walk ----------
   * free digits [0, m) are walked in reflected ternary Gray order inside a thread (3^m / segs steps from the
   * segment start), digits [m, nfree) are the ternary digits of the block number t, one block per segs threads.
   * A hit is (t, step), decoded on the host. */
  const WGSL = `
struct Params { nv: u32, nfree: u32, m: u32, nk: u32, tStart: u32, tCount: u32, capacity: u32, segs: u32, F: u32, slack: f32, p0: u32, p1: u32 };
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> tab: array<f32>;   // br[nk] bi[nk] tr[nv*3*nk] ti[nv*3*nk] lo[nk] hi[nk]
@group(0) @binding(2) var<storage, read> idx: array<u32>;   // free[nfree] preset[nv]
@group(0) @binding(3) var<storage, read_write> count: atomic<u32>;
@group(0) @binding(4) var<storage, read_write> recs: array<vec2<u32>>;
const MAXV: u32 = 32u;
const MAXM: u32 = 12u;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= P.tCount * P.segs) { return; }
  let nk = P.nk; let nv = P.nv; let m = P.m;
  let TR = 2u * nk; let TI = TR + nv * 3u * nk; let LO = TI + nv * 3u * nk; let HI = LO + nk;
  let t = P.tStart + gid.x / P.segs;
  var total = 1u; for (var d = 0u; d < m; d++) { total *= 3u; }
  let segLen = total / P.segs; let g0 = (gid.x % P.segs) * segLen;
  var z: array<u32, MAXV>;
  for (var v = 0u; v < nv; v++) { z[v] = idx[P.nfree + v]; }
  var a: array<u32, MAXM>; var dir: array<i32, MAXM>; var gg = g0;
  for (var d = 0u; d < m; d++) { a[d] = gg % 3u; gg = gg / 3u; }
  var par = 0u;
  for (var e = 0u; e < m; e++) { let d = m - 1u - e; if (par % 2u == 0u) { z[idx[d]] = a[d]; dir[d] = 1; } else { z[idx[d]] = 2u - a[d]; dir[d] = -1; } par += a[d]; }
  var tt = t;
  for (var d = m; d < P.nfree; d++) { z[idx[d]] = tt % 3u; tt = tt / 3u; }
  var dr: array<f32, 8>; var di: array<f32, 8>;
  for (var f = 0u; f < P.F; f++) {
    var sr = tab[f]; var si = tab[nk + f];
    for (var v = 0u; v < nv; v++) { let o = (v * 3u + z[v]) * nk + f; sr += tab[TR + o]; si += tab[TI + o]; }
    dr[f] = sr; di[f] = si;
  }
  var step = g0;
  loop {
    var ok = true;
    for (var f = 0u; f < P.F; f++) { let x = dr[f] * dr[f] + di[f] * di[f]; if (x < tab[LO + f] - P.slack || x > tab[HI + f] + P.slack) { ok = false; break; } }
    if (ok) {
      for (var f = P.F; f < nk; f++) {
        var sr = tab[f]; var si = tab[nk + f];
        for (var v = 0u; v < nv; v++) { let o = (v * 3u + z[v]) * nk + f; sr += tab[TR + o]; si += tab[TI + o]; }
        let x = sr * sr + si * si; if (x < tab[LO + f] - P.slack || x > tab[HI + f] + P.slack) { ok = false; break; }
      }
    }
    if (ok) { let slot = atomicAdd(&count, 1u); if (slot < P.capacity) { recs[slot] = vec2<u32>(t, step); } }
    if (step + 1u >= g0 + segLen) { break; }
    var d = 0u; var moved = false;
    loop {
      if (d >= m) { break; }
      let v = idx[d]; let o = z[v]; let nq = i32(o) + dir[d];
      if (nq >= 0 && nq <= 2) {
        let w = u32(nq);
        for (var f = 0u; f < P.F; f++) { dr[f] += tab[TR + (v * 3u + w) * nk + f] - tab[TR + (v * 3u + o) * nk + f]; di[f] += tab[TI + (v * 3u + w) * nk + f] - tab[TI + (v * 3u + o) * nk + f]; }
        z[v] = w; moved = true; break;
      }
      dir[d] = -dir[d]; d++;
    }
    if (!moved) { break; }
    step++;
  }
}`;
  const SLACK = 1.0;   // f32 drift over a segment stays far below this; the host check is exact
  let gpuPipe = null;
  function pipe() {
    if (gpuPipe) return gpuPipe;
    const bgl = device.createBindGroupLayout({ entries: [0, 1, 2, 3, 4].map(i => ({ binding: i, visibility: GPUShaderStage.COMPUTE, buffer: { type: i === 0 ? "uniform" : i < 3 ? "read-only-storage" : "storage" } })) });
    const pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }), compute: { module: device.createShaderModule({ code: WGSL }), entryPoint: "main" } });
    return (gpuPipe = { bgl, pipeline });
  }
  /* f64 PSD from scratch; fills psd, true if inside [lo, hi] at every frequency */
  function exact(lf, z, lo, hi, psd) {
    const { br, bi, tr, ti } = tables(lf);
    for (let f = 0; f < nk; f++) {
      let sr = br[f], si = bi[f]; for (let v = 0; v < lf.nv; v++) { sr += tr[(v * 3 + z[v]) * nk + f]; si += ti[(v * 3 + z[v]) * nk + f]; }
      const x = sr * sr + si * si; if (x < lo[f] || x > hi[f]) return false; psd[f] = x;
    }
    return true;
  }
  async function walkGPU(lf, free, preset, lo, hi, visit, progressEvery, pFrom, pTo) {
    const nfree = free.length, m = Math.min(nfree, 9), blocks = 3 ** (nfree - m), steps = 3 ** m, segs = 3 ** Math.min(m, 3);
    if (lf.nv > 32) throw new Error("too many phase variables for the shader");
    const { br, bi, tr, ti } = tables(lf), F = Math.min(8, nk);
    const tab = new Float32Array(4 * nk + 6 * lf.nv * nk);
    tab.set(br, 0); tab.set(bi, nk); tab.set(tr, 2 * nk); tab.set(ti, 2 * nk + 3 * lf.nv * nk);
    const LO = 2 * nk + 6 * lf.nv * nk; for (let f = 0; f < nk; f++) { tab[LO + f] = Math.max(-1e30, lo[f]); tab[LO + nk + f] = Math.min(1e30, hi[f]); }
    const idx = new Uint32Array(nfree + lf.nv); idx.set(free, 0); for (let v = 0; v < lf.nv; v++) idx[nfree + v] = preset[v];
    const { bgl, pipeline } = pipe();
    const mk = (arr, usage) => { const b = device.createBuffer({ size: Math.max(16, arr.byteLength), usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true }); new arr.constructor(b.getMappedRange()).set(arr); b.unmap(); return b; };
    const sub = Math.max(1, Math.min(blocks, Math.floor(4e7 / steps)));   // blocks per dispatch: short kernels keep the display responsive
    const run = async (capacity) => {
      const tb = mk(tab, GPUBufferUsage.STORAGE), ib = mk(idx, GPUBufferUsage.STORAGE), cb = mk(new Uint32Array(4), GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
      const rb = device.createBuffer({ size: capacity * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }), uniforms = [];
      let since = 0;
      for (let t0 = 0; t0 < blocks; t0 += sub) {
        const tn = Math.min(sub, blocks - t0), ub = new ArrayBuffer(48), u32 = new Uint32Array(ub), f32 = new Float32Array(ub);
        u32.set([lf.nv, nfree, m, nk, t0, tn, capacity, segs, F]); f32[9] = SLACK;
        const u = mk(u32, GPUBufferUsage.UNIFORM); uniforms.push(u);
        const bind = device.createBindGroup({ layout: bgl, entries: [u, tb, ib, cb, rb].map((b, i) => ({ binding: i, resource: { buffer: b } })) });
        const enc = device.createCommandEncoder(), pass = enc.beginComputePass(); pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.dispatchWorkgroups(Math.ceil(tn * segs / 64)); pass.end();
        device.queue.submit([enc.finish()]);
        if (++since >= 16) { since = 0; await device.queue.onSubmittedWorkDone(); if (progressEvery) report(pFrom + (pTo - pFrom) * (t0 + tn) / blocks); }
      }
      const readC = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), readR = device.createBuffer({ size: capacity * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = device.createCommandEncoder(); enc.copyBufferToBuffer(cb, 0, readC, 0, 16); enc.copyBufferToBuffer(rb, 0, readR, 0, capacity * 8); device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
      await readC.mapAsync(GPUMapMode.READ); const cnt = new Uint32Array(readC.getMappedRange())[0]; readC.unmap();
      let hits = null;
      if (cnt <= capacity) { await readR.mapAsync(GPUMapMode.READ); hits = new Uint32Array(readR.getMappedRange().slice(0, cnt * 8)); readR.unmap(); }
      for (const b of [tb, ib, cb, rb, readC, readR, ...uniforms]) b.destroy();
      return { cnt, hits };
    };
    const tm = opts && opts.timing, t0 = tm ? performance.now() : 0;
    let res = await run(1 << 20); if (!res.hits) res = await run(res.cnt + 1024);
    const t1 = tm ? performance.now() : 0;
    const z = Int8Array.from(preset), psd = new Float64Array(nk), dig = new Uint8Array(m);
    for (let h = 0; h < res.cnt; h++) {
      let t = res.hits[2 * h], step = res.hits[2 * h + 1];
      for (let d = 0; d < m; d++) { dig[d] = step % 3; step = Math.floor(step / 3); }
      let par = 0; for (let d = m - 1; d >= 0; d--) { z[free[d]] = par % 2 === 0 ? dig[d] : 2 - dig[d]; par += dig[d]; }
      for (let d = m; d < nfree; d++) { z[free[d]] = t % 3; t = Math.floor(t / 3); }
      if (exact(lf, z, lo, hi, psd)) visit(z, psd);
    }
    if (tm) { tm.gpu = (tm.gpu || 0) + t1 - t0; tm.host = (tm.host || 0) + performance.now() - t1; tm.hits = (tm.hits || 0) + res.cnt; }
    return blocks * steps;
  }
  const walk = device ? walkGPU : walkCPU;

  const la = setup(slice.X), lb = setup(slice.Y);
  /* K-pinning: two phases (fibers differing mod 3) in the row with more variables, one in the other */
  const bigIsA = la.nv >= lb.nv, big = bigIsA ? la : lb, small = bigIsA ? lb : la;
  const pinBig = [0]; for (let v = 1; v < big.nv; v++) if ((big.rep[v] - big.rep[0]) % 3) { pinBig.push(v); break; }
  const freeSmall = []; for (let v = 1; v < small.nv; v++) freeSmall.push(v);
  const freeBig = []; for (let v = 0; v < big.nv; v++) if (!pinBig.includes(v)) freeBig.push(v);
  const top = slice.top || [], walkBig = freeBig.slice(0, freeBig.length - top.length), presetBig = new Int8Array(big.nv);
  top.forEach((t, i) => { presetBig[freeBig[freeBig.length - top.length + i]] = t; });
  const loAll = new Float64Array(nk).fill(-1), hiAll = new Float64Array(nk).fill(T + 1e-6);

  /* small family, whole: survivors keyed by PAF (b keyed by -2 - PAF), and the window they define */
  const bank = new Map(), win = { lo: new Float64Array(nk).fill(Infinity), hi: new Float64Array(nk).fill(-Infinity) };
  let survSmall = 0;
  const statesSmall = await walk(small, freeSmall, new Int8Array(small.nv), loAll, hiAll, (z, psd) => {
    const k = key(paf(build(small, z)), bigIsA);   // b is keyed as -2 - PAF; small is b exactly when big is a
    let list = bank.get(k); if (!list) bank.set(k, list = []); list.push(Int8Array.from(z)); survSmall++;
    for (let f = 0; f < nk; f++) { const t = T - psd[f]; if (t < win.lo[f]) win.lo[f] = t; if (t > win.hi[f]) win.hi[f] = t; }
  }, 0, 0, 0.05);
  const eps = 1e-6 * T + 1e-3; for (let f = 0; f < nk; f++) { win.lo[f] -= eps; win.hi[f] += eps; }
  report(0.05);

  /* large family, this slice's range: inside the window, keyed the other way, looked up, verified exactly */
  const pairs = []; let passBig = 0, statesBig = 0;
  if (survSmall) statesBig = await walk(big, walkBig, presetBig, win.lo, win.hi, (z) => {
    passBig++;
    const a = build(big, z), k = key(paf(a), !bigIsA), hit = bank.get(k); if (!hit) return;
    for (const zs of hit) {
      const b = build(small, zs), x = bigIsA ? a : b, y = bigIsA ? b : a, px = paf(x), py = paf(y);
      let good = true; for (let s = 1; s <= NK; s++) if (px[s] + py[s] !== -2) { good = false; break; }
      if (good) pairs.push({ a: Array.from(x, v => (v > 0 ? "+" : "-")).join(""), b: Array.from(y, v => (v > 0 ? "+" : "-")).join("") });
    }
  }, 1 << 22, 0.05, 0.99);
  report(1);
  return { cls: slice.cls, top, statesSmall, statesBig, survSmall, passBig, pairs, gpu: !!device };
}
if (typeof module !== "undefined") module.exports = { lp9pWork };
