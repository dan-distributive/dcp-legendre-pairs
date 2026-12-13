#!/usr/bin/env node
/* @file test-census.js  The JS census work function returns exactly the records of `lp9c enum`.
 * @author Dan Desjardins (with Claude)
 * @date 2026-11-17
 *
 * Why: the DCP side (JS) and the low side and join (C) must agree byte for byte on keys and codes, or the
 * join silently loses pairs. Runs p = 5 whole, a p = 13 window and a p = 17 window (~1 min).
 *   node test-census.js [path/to/lp9c]
 */
"use strict";
const { execFileSync } = require("child_process"), fs = require("fs"), os = require("os"), path = require("path");
const { lp9cWork } = require("./lp9c-work.js");
const BIN = process.argv[2] || path.join(__dirname, "lp9c");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lp9c-"));
const sorted = (buf) => { const r = []; for (let i = 0; i < buf.length; i += 16) r.push(buf.subarray(i, i + 16).toString("hex")); return r.sort(); };
const cases = [
  { p: 5, kind: "A", lo: 0, hi: 3, from: 0, to: 1200 },
  { p: 5, kind: "B", lo: 4, hi: 7, from: 0, to: 1200 },
  { p: 13, kind: "B", lo: 10, hi: 19, from: 4000000, to: 4040000 },
  { p: 13, kind: "A", lo: 0, hi: 9, from: 0, to: 300000 },
  { p: 17, kind: "B", lo: 13, hi: 25, from: 340012345, to: 340013345 },
];
(async () => {
let fail = 0;
for (const c of cases) {
  const out = path.join(tmp, "c.bin");
  execFileSync(BIN, ["enum", c.p, c.kind, c.lo, c.hi, c.from, c.to, out].map(String), { env: Object.assign({}, process.env, { OMP_NUM_THREADS: "4" }), stdio: ["ignore", "ignore", "ignore"] });
  const t0 = Date.now(), r = await lp9cWork(c), ms = Date.now() - t0;
  const a = sorted(fs.readFileSync(out)), b = sorted(Buffer.from(r.recs, "base64"));
  const same = a.length === b.length && a.every((x, i) => x === b[i]);
  console.log(`${same ? "ok  " : "FAIL"} p=${c.p} ${c.kind} [${c.from},${c.to}): C ${a.length} records, JS ${b.length} (outers ${r.outers}, leaves ${r.leaves}, ${ms} ms)`);
  if (!same) fail++;
}
fs.rmSync(tmp, { recursive: true, force: true });
if (fail) { console.log(`${fail} case(s) differ`); process.exit(1); }
console.log("PASS: JS work function matches lp9c enum");
})();
