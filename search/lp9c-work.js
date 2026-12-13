/* @file lp9c-work.js  DCP work function for the LP(9p) parent census (port of `lp9c enum`), CPU or WebGPU.
 * @author Dan Desjardins (with Claude)
 * @date 2026-11-17
 *
 * Why: Blackthorn (Zenodo 23679164) closed every symmetric family of prescribed LP(153); the census of
 * parent pairs with no symmetry is the next exhaustive step, and its expensive half (high-side rows) runs
 * on DCP. A slice is a range [from, to) of raw outer indices; the function enumerates the canonical rows in
 * it and returns their 16-byte records (key lo, key hi, outer, inner as little-endian uint32), base64.
 *
 * opts = { device }: a WebGPU device walks the inner columns. The host still picks canonical outers and their
 * base sums; the GPU gives each outer 10^K threads (first K inner digits from the thread id) that walk the
 * rest in f32 with bounds widened by a margin, so it returns a superset of the CPU's leaves. Every hit is
 * re-checked on the host in f64 with the CPU's own summation order, so both paths return the same records
 * (test-census.js, test-census-gpu.js).
 */
async function lp9cWork(slice, opts) {
  const device = (opts && opts.device) || null;
  const p = slice.p, M = 3 * p, L = 9 * p, H = (p - 1) / 2, NS = (M - 1) / 2, sg = slice.kind === "A" ? 1 : -1, lo = slice.lo, hi = slice.hi;
  const chi = new Int8Array(p); for (let x = 1; x < p; x++) chi[x * x % p] = 1; for (let r = 1; r < p; r++) if (!chi[r]) chi[r] = -1;
  const posj = []; for (let r = 0; r < p; r++) posj.push([0, 0, 0]); for (let j = 0; j < M; j++) posj[j % p][j % 3] = j;
  let rho = 0; for (let c = 2; c < p && !rho; c++) { let x = 1, ord = 0; do { x = x * c % p; ord++; } while (x !== 1); if (ord === p - 1) rho = c; }
  const g = rho * rho % p, colr = [0]; for (let i = 0, x = 1; i < H; i++, x = x * g % p) colr[1 + i] = x; for (let i = 0, x = 1; i < H; i++, x = x * g % p) colr[1 + H + i] = x * rho % p;
  const ks = []; for (let k = 1; k <= NS; k++) if (k % 3) ks.push(k); const NK = ks.length;
  const gcd = (a, b) => { while (b) { const t = a % b; a = b; b = t; } return a; };
  const half = []; for (let w = 1; w < M; w++) if (gcd(w, M) === 1 && chi[w % p] === 1 && w <= M - w) half.push(w);
  const V = [-3, -1, 1, 3], SUMS = [1, 3, -3], opt = [[], [], []], on3 = [[], [], []];
  for (let c = 0; c < 3; c++) for (const a of V) for (const b of V) for (const d of V) if (a + b + d === SUMS[c]) { opt[c].push([a, b, d]); on3[c].push((Math.abs(a) === 3) + (Math.abs(b) === 3) + (Math.abs(d) === 3)); }
  const PERM = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const operm = opt.map(os => PERM.map(q => os.map(o => os.findIndex(o2 => o2[0] === o[q[0]] && o2[1] === o[q[1]] && o2[2] === o[q[2]]))));
  const ccls = (i) => i === 0 ? 0 : (sg * chi[colr[i]] > 0 ? 1 : 2);
  const S3 = 2 * L - 2 * M + 2, att3 = new Uint8Array(S3 + 1);
  for (let a = -M; a <= M; a += 2) for (let b = -M; b <= M; b += 2) { const c = 1 - a - b; if (c >= -M && c <= M) { const q = a * a + b * b + c * c; if (q <= S3) att3[q] = 1; } }
  const lim = 2 * L + 2 + 1e-6, rlim = Math.sqrt(lim);
  const NC = 2 * H + 1, cr = new Float64Array(NC * 12 * NK), ci = new Float64Array(NC * 12 * NK);
  for (let i = 0; i < NC; i++) { const c = ccls(i);
    for (let o = 0; o < opt[c].length; o++) for (let f = 0; f < NK; f++) { let a = 0, b = 0;
      for (let t = 0; t < 3; t++) { const j = posj[colr[i]][t], an = 2 * Math.PI * ks[f] * j / M; a += opt[c][o][t] * Math.cos(an); b += opt[c][o][t] * Math.sin(an); }
      cr[(i * 12 + o) * NK + f] = a; ci[(i * 12 + o) * NK + f] = b; } }
  const image = (d, e, q, out) => {
    out[0] = operm[0][q][d[0]]; const c1 = ccls(1), c2 = ccls(1 + H);
    for (let i = 0; i < H; i++) { out[1 + i] = operm[c1][q][d[1 + (i + e) % H]]; out[1 + H + i] = operm[c2][q][d[1 + H + (i + e) % H]]; }
  };
  const fold = (s) => { s %= M; return s <= NS ? s : M - s; };
  const X = new Int32Array(M), pv = new Int32Array(NS + 1), cur = new Int32Array(NS + 1), best = new Int32Array(NS + 1);
  let recs = new Uint32Array(4096), nrec = 0;
  const byn3 = new Array(3 * p + 1).fill(0);
  let outers = 0, leaves = 0, psdOk = 0, kept = 0;
  const img = new Int32Array(NC), cin = ccls(1 + H), nin = opt[cin].length;
  /* DCP drops a sandbox that stays silent, and a slice can scan long raw ranges with no canonical outer */
  /* progress every 15 s (the scheduler wants 15-30 s): fraction of the slice's outer indices walked, results encoding the last 5% */
  let lastBeat = 0, done = 0;
  const beat = (f) => { if (f !== undefined) done = Math.max(done, Math.min(1, f)); const t = Date.now(); if (t - lastBeat > 15000) { lastBeat = t; if (typeof progress === "function") progress(done); } };

  /* a leaf that passed the PSD test: canonical under the outer's stabilizer, 3-compression test, key, record */
  function emit(oi, d, dig, stab, n3) {
    for (let i = 0; i < H; i++) d[1 + H + i] = dig[i];
    if (stab.length) {
      for (let k = 0; k < stab.length; k++) { image(d, stab[k][0], stab[k][1], img); for (let i = 1 + H; i <= 2 * H; i++) { if (img[i] < d[i]) return; if (img[i] > d[i]) break; } }
    }
    for (let i = 0; i < NC; i++) { const c = ccls(i), o = opt[c][d[i]]; for (let t = 0; t < 3; t++) X[posj[colr[i]][t]] = o[t]; }
    psdOk++;
    let s0 = 0, s1 = 0, s2 = 0; for (let j = 0; j < M; j += 3) s0 += X[j]; for (let j = 1; j < M; j += 3) s1 += X[j]; for (let j = 2; j < M; j += 3) s2 += X[j];
    const q3 = S3 - s0 * s0 - s1 * s1 - s2 * s2; if (q3 < 0 || !att3[q3]) return;
    for (let s = 0; s <= NS; s++) { let t = 0; for (let i = 0; i < M; i++) t += X[i] * X[(i + s) % M]; pv[s] = sg < 0 ? (s === 0 ? 2 * L - 4 : -6) - t : t; }
    let have = false;
    for (const w of half) { for (let s = 0; s <= NS; s++) cur[s] = pv[fold(w * s)];
      let lt = !have; if (have) for (let s = 0; s <= NS; s++) { if (cur[s] !== best[s]) { lt = cur[s] < best[s]; break; } }
      if (lt) { best.set(cur); have = true; } }
    let h1 = 0x811c9dc5, h2 = 0x9747b28c;
    for (let s = 0; s <= NS; s++) { const v = (best[s] + 100003) >>> 0; h1 = Math.imul(h1 ^ v, 0x01000193) >>> 0; h1 = (h1 ^ (h1 >>> 15)) >>> 0; h2 = Math.imul(h2 ^ v, 0x5bd1e995) >>> 0; h2 = (h2 ^ (h2 >>> 13)) >>> 0; }
    let inner = 0; for (let i = H - 1; i >= 0; i--) inner = inner * 10 + dig[i];
    if (nrec * 4 + 4 > recs.length) { const r2 = new Uint32Array(recs.length * 2); r2.set(recs); recs = r2; }
    recs[nrec * 4] = h1; recs[nrec * 4 + 1] = h2; recs[nrec * 4 + 2] = oi; recs[nrec * 4 + 3] = inner; nrec++;
    kept++; byn3[n3]++;
  }

  /* canonical outers of the slice, in order: digits, stabilizer, n3, base sums */
  function* canonicalOuters() {
    const total = 12 * 10 ** H, to = Math.min(slice.to, total);
    for (let oi = slice.from; oi < to; oi++) {
      if ((oi & 4095) === 0) beat(0.95 * (oi - slice.from) / (to - slice.from));
      const d = new Int32Array(NC);
      let x = oi; d[0] = x % 12; x = Math.floor(x / 12); for (let i = 0; i < H; i++) { d[1 + i] = x % 10; x = Math.floor(x / 10); }
      let n3o = on3[0][d[0]]; for (let i = 1; i <= H; i++) n3o += on3[ccls(i)][d[i]];
      if (n3o > hi || n3o + 3 * H < lo) continue;
      const stab = []; let skip = false;
      for (let e = 0; e < H && !skip; e++) for (let q = 0; q < 6 && !skip; q++) {
        if (!e && !q) continue;
        image(d, e, q, img);
        let cmp = 0; for (let i = 0; i <= H && !cmp; i++) cmp = (img[i] > d[i]) - (img[i] < d[i]);
        if (cmp < 0) skip = true; else if (!cmp) stab.push([e, q]);
      }
      if (skip) continue;
      outers++;
      const br = new Float64Array(NK), bi = new Float64Array(NK);
      for (let f = 0; f < NK; f++) { let a = 0, b = 0; for (let i = 0; i <= H; i++) { a += cr[(i * 12 + d[i]) * NK + f]; b += ci[(i * 12 + d[i]) * NK + f]; } br[f] = a; bi[f] = b; }
      yield { oi, d, stab, n3o, br, bi };
    }
  }

  const pr = new Float64Array((H + 1) * NK), pi = new Float64Array((H + 1) * NK), n3p = new Int32Array(H + 1), dig = new Int32Array(H);

  /* CPU walk of one outer's inner columns (the reference) */
  function walkCPU(o) {
    pr.set(o.br); pi.set(o.bi); n3p[0] = o.n3o;
    let lev = 0; dig[0] = -1;
    while (lev >= 0) {
      if (++dig[lev] >= nin) { lev--; continue; }
      const col = 1 + H + lev, n3 = n3p[lev] + on3[cin][dig[lev]], rem = H - 1 - lev, cb = (col * 12 + dig[lev]) * NK, pb = lev * NK;
      if (n3 > hi || n3 + 3 * rem < lo) continue;
      if (lev < H - 1) {
        const bnd = (rlim + 6 * rem) * (rlim + 6 * rem), nb = pb + NK; let out = false;
        for (let f = 0; f < NK; f++) { const a = pr[pb + f] + cr[cb + f], b = pi[pb + f] + ci[cb + f]; pr[nb + f] = a; pi[nb + f] = b; if (a * a + b * b > bnd) { out = true; break; } }
        if (out) continue;
        n3p[lev + 1] = n3; lev++; dig[lev] = -1; continue;
      }
      leaves++;
      let ok = true;
      for (let f = 0; f < NK; f++) { const a = pr[pb + f] + cr[cb + f], b = pi[pb + f] + ci[cb + f]; if (a * a + b * b > lim) { ok = false; break; } }
      if (ok) emit(o.oi, o.d, dig, o.stab, n3);
    }
  }

  /* exact host check of a GPU hit: the CPU's walk along this one path, f64, same order of additions */
  function checkHit(o, inner) {
    for (let i = 0; i < H; i++) { dig[i] = inner % 10; inner = Math.floor(inner / 10); }
    let n3 = o.n3o;
    for (let f = 0; f < NK; f++) { pr[f] = o.br[f]; pi[f] = o.bi[f]; }
    for (let lev = 0; lev < H; lev++) {
      const col = 1 + H + lev, rem = H - 1 - lev, cb = (col * 12 + dig[lev]) * NK;
      n3 += on3[cin][dig[lev]];
      if (n3 > hi || n3 + 3 * rem < lo) return;
      const lim2 = lev < H - 1 ? (rlim + 6 * rem) * (rlim + 6 * rem) : lim;
      for (let f = 0; f < NK; f++) { const a = pr[f] + cr[cb + f], b = pi[f] + ci[cb + f]; pr[f] = a; pi[f] = b; if (a * a + b * b > lim2) return; }
    }
    leaves++;
    emit(o.oi, o.d, dig, o.stab, n3);
  }

  async function walkGPU() {
    const K = Math.min(5, H - 1), R = H - K, T = 10 ** K;   // threads per outer, levels walked per thread
    const BATCH = Math.max(1, Math.floor(2 ** 22 / T)), CAP = 1 << 18, SLACK = 0.5;
    /* inner-column table, f32: tab[(j * 10 + o) * NK + f] for j = 0..H-1 */
    const tab = new Float32Array(H * 10 * NK * 2);
    for (let j = 0; j < H; j++) for (let o = 0; o < nin; o++) for (let f = 0; f < NK; f++) { const s = ((1 + H + j) * 12 + o) * NK + f, t = (j * 10 + o) * NK + f; tab[2 * t] = cr[s]; tab[2 * t + 1] = ci[s]; }
    const bounds = []; for (let rem = 0; rem < H; rem++) bounds.push(((rlim + 6 * rem) * (rlim + 6 * rem) + SLACK).toFixed(6));
    const P10 = []; for (let j = 0; j < H; j++) P10.push(10 ** j);
    let body = "";
    const lvl = (j, prev, n3prev) => {   // generated nested loop for inner column j, reading partial sums `prev`
      const rem = H - 1 - j, leaf = j === H - 1, nxt = `s${j}`;
      let c = `for (var d${j}: u32 = 0u; d${j} < 10u; d${j}++) {\n  let n${j} = ${n3prev} + on3[d${j}];\n  if (n${j} > u.hi || n${j} + ${3 * rem} < u.lo) { continue; }\n`;
      if (leaf) {
        c += `  var ok = true;\n  for (var f = 0u; f < NK; f++) { let v = ${prev}[f] + tab[(${j}u * 10u + d${j}) * NK + f]; if (dot(v, v) > LIM) { ok = false; break; } }\n`;
        c += `  if (ok) { let k = atomicAdd(&cnt, 1u); if (k < u.cap) { hits[k] = vec2<u32>(slot, inner${j} + d${j} * ${P10[j]}u); } }\n}\n`;
      } else {
        c += `  var ${nxt}: array<vec2<f32>, NK>; var bad = false;\n  for (var f = 0u; f < NK; f++) { let v = ${prev}[f] + tab[(${j}u * 10u + d${j}) * NK + f]; ${nxt}[f] = v; if (dot(v, v) > ${bounds[rem]}) { bad = true; break; } }\n  if (bad) { continue; }\n`;
        c += `  let inner${j + 1} = inner${j} + d${j} * ${P10[j]}u;\n` + lvl(j + 1, nxt, `n${j}`).replace(/^/gm, "  ") + `}\n`;
      }
      return c;
    };
    body = lvl(K, "s", "n");
    const WGSL = `
const NK: u32 = ${NK}u;
const LIM: f32 = ${(lim + SLACK).toFixed(6)};
struct U { nOuter: u32, cap: u32, lo: i32, hi: i32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> tab: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read> base: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> n3o: array<i32>;
@group(0) @binding(4) var<storage, read_write> cnt: atomic<u32>;
@group(0) @binding(5) var<storage, read_write> hits: array<vec2<u32>>;
var<private> on3: array<i32, 10> = array<i32, 10>(${Array.from({ length: 10 }, (_, o) => o < nin ? on3[cin][o] : 99).join(", ")});
var<private> BND: array<f32, ${H}> = array<f32, ${H}>(${bounds.join(", ")});
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let id = gid.x + gid.y * nw.x * 64u;
  let slot = id / ${T}u; let pre = id % ${T}u;
  if (slot >= u.nOuter) { return; }
  var s: array<vec2<f32>, NK>;
  for (var f = 0u; f < NK; f++) { s[f] = base[slot * NK + f]; }
  var n = n3o[slot];
  var q = pre;
  for (var j = 0u; j < ${K}u; j++) {
    let d = q % 10u; q = q / 10u;
    n = n + on3[d];
    let rem = ${H - 1}u - j;
    if (n > u.hi || n + 3 * i32(rem) < u.lo) { return; }
    for (var f = 0u; f < NK; f++) { let v = s[f] + tab[(j * 10u + d) * NK + f]; s[f] = v; if (dot(v, v) > BND[rem]) { return; } }
  }
  let inner${K} = pre;
${body.replace(/^/gm, "  ")}
}`;
    const bgl = device.createBindGroupLayout({ entries: [0, 1, 2, 3, 4, 5].map(i => ({ binding: i, visibility: GPUShaderStage.COMPUTE, buffer: { type: i === 0 ? "uniform" : i < 4 ? "read-only-storage" : "storage" } })) });
    const module = device.createShaderModule({ code: WGSL });
    if (module.getCompilationInfo) { const info = await module.getCompilationInfo(); const err = info.messages.filter(m => m.type === "error"); if (err.length) throw new Error("WGSL: " + err.map(m => `${m.lineNum}:${m.message}`).join("; ")); }
    const pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }), compute: { module, entryPoint: "main" } });
    const mk = (arr, usage) => { const b = device.createBuffer({ size: Math.max(16, arr.byteLength), usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true }); new arr.constructor(b.getMappedRange()).set(arr); b.unmap(); return b; };
    const tabB = mk(tab, GPUBufferUsage.STORAGE), hitsB = device.createBuffer({ size: CAP * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const baseB = device.createBuffer({ size: BATCH * NK * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }), n3B = device.createBuffer({ size: Math.max(16, BATCH * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const cntB = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }), uB = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const readC = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), readH = device.createBuffer({ size: CAP * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const bind = device.createBindGroup({ layout: bgl, entries: [uB, tabB, baseB, n3B, cntB, hitsB].map((b, i) => ({ binding: i, resource: { buffer: b } })) });
    const run = async (batch) => {
      const bs = new Float32Array(batch.length * NK * 2), n3s = new Int32Array(batch.length);
      batch.forEach((o, k) => { for (let f = 0; f < NK; f++) { bs[(k * NK + f) * 2] = o.br[f]; bs[(k * NK + f) * 2 + 1] = o.bi[f]; } n3s[k] = o.n3o; });
      device.queue.writeBuffer(baseB, 0, bs); device.queue.writeBuffer(n3B, 0, n3s);
      const uu = new ArrayBuffer(16), dv = new DataView(uu); dv.setUint32(0, batch.length, true); dv.setUint32(4, CAP, true); dv.setInt32(8, lo, true); dv.setInt32(12, hi, true);
      device.queue.writeBuffer(uB, 0, uu); device.queue.writeBuffer(cntB, 0, new Uint32Array(4));
      const groups = Math.ceil(batch.length * T / 64), gx = Math.min(groups, 65535), gy = Math.ceil(groups / gx);
      const enc = device.createCommandEncoder(), pass = enc.beginComputePass(); pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.dispatchWorkgroups(gx, gy); pass.end();
      enc.copyBufferToBuffer(cntB, 0, readC, 0, 16); enc.copyBufferToBuffer(hitsB, 0, readH, 0, CAP * 8); device.queue.submit([enc.finish()]);
      await readC.mapAsync(GPUMapMode.READ); const n = new Uint32Array(readC.getMappedRange())[0]; readC.unmap();
      if (n > CAP) { for (const o of batch) walkCPU(o); return; }   // too many hits: this batch on the CPU instead
      await readH.mapAsync(GPUMapMode.READ); const h = new Uint32Array(readH.getMappedRange().slice(0, n * 8)); readH.unmap();
      for (let i = 0; i < n; i++) checkHit(batch[h[2 * i]], h[2 * i + 1]);
    };
    let batch = [];
    for (const o of canonicalOuters()) {
      batch.push(o);
      if (batch.length === BATCH) { await run(batch); batch = []; beat(); }
    }
    if (batch.length) await run(batch);
    for (const b of [tabB, hitsB, baseB, n3B, cntB, uB, readC, readH]) b.destroy();
  }

  beat();
  if (device) await walkGPU();
  else for (const o of canonicalOuters()) { walkCPU(o); beat(); }
  beat(0.95);

  /* base64 by hand: the same code runs in browsers, Node and the DCP sandbox */
  const bytes = new Uint8Array(recs.buffer, 0, nrec * 16), A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const parts = []; let chunk = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0, b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    chunk += A[b0 >> 2] + A[((b0 & 3) << 4) | (b1 >> 4)] + (i + 1 < bytes.length ? A[((b1 & 15) << 2) | (b2 >> 6)] : "=") + (i + 2 < bytes.length ? A[b2 & 63] : "=");
    if (chunk.length > 65536) { parts.push(chunk); chunk = ""; beat(); }   // dense slices encode up to ~64 MB here
  }
  parts.push(chunk);
  return { p, kind: slice.kind, lo, hi, from: slice.from, to: slice.to, outers, leaves, psd: psdOk, kept, byn3: byn3.slice(lo, hi + 1), recs: parts.join(""), gpu: !!device };
}
if (typeof module !== "undefined") module.exports = { lp9cWork };
