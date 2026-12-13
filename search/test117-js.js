// Validate the DCP work function on LP(117): every class as one slice (expect exactly one pair, in class 187),
// then class 187 cut into slices by top phases (the pair must be found in exactly one of them).
//   node test117-js.js [workers]
"use strict";
const { fork } = require("child_process"), fs = require("fs");
if (process.argv[2] === "child") {
  global.progress = () => {};
  const { lp9pWork } = require("./lp9p-work.js");
  process.on("message", async (job) => { const t0 = Date.now(); const r = await lp9pWork(job); r.ms = Date.now() - t0; process.send(r); });
  return;
}
const reps = fs.readFileSync("reps13.txt", "utf8").trim().split("\n").map((l, i) => { const [X, Y] = l.split(" "); return { cls: i, p: 13, X, Y }; });
const W = +(process.argv[2] || 8), t0 = Date.now();
function runAll(jobs) {
  return new Promise((done) => {
    const out = []; let next = 0, live = 0;
    for (let w = 0; w < W; w++) {
      const c = fork(__filename, ["child"]); live++;
      const feed = () => { if (next < jobs.length) c.send(jobs[next++]); else { c.kill(); if (--live === 0) done(out); } };
      c.on("message", (r) => { out.push(r); feed(); }); feed();
    }
  });
}
(async () => {
  const all = await runAll(reps);
  if (process.env.DUMP) fs.writeFileSync(process.env.DUMP, JSON.stringify(all.map(({ ms, ...r }) => r).sort((x, y) => x.cls - y.cls)));   // reference for the GPU test
  const states = all.reduce((t, r) => t + r.statesSmall + r.statesBig, 0), pairs = all.flatMap(r => r.pairs.map(p => ({ cls: r.cls, ...p })));
  console.log(`117, ${all.length} classes as single slices: ${pairs.length} pair(s) in class(es) ${[...new Set(pairs.map(p => p.cls))].join(",")}; ${states.toExponential(2)} states in ${((Date.now() - t0) / 1000).toFixed(0)} s (${(states / ((Date.now() - t0) / 1000)).toExponential(2)}/s on ${W} processes)`);
  const c187 = reps[187], sliced = [0, 1, 2].flatMap(x => [0, 1, 2].map(y => ({ ...c187, top: [x, y] })));
  const parts = await runAll(sliced), hits = parts.filter(r => r.pairs.length);
  console.log(`class 187 in 9 slices: pair found in ${hits.length} slice(s) (top ${hits.map(h => JSON.stringify(h.top)).join(" ")}), same pair: ${hits.length === 1 && hits[0].pairs[0].a === pairs[0].a}`);
  console.log(pairs.length === 1 && pairs[0].cls === 187 && hits.length === 1 ? "PASS" : "FAIL");
})();
