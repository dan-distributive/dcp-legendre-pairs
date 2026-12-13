#!/usr/bin/env node
/* Fast check of both walk paths (well under a minute): CPU against saved references on a few 117 classes,
 * including class 187 which holds the pair, then the GPU in headless Chrome against fresh CPU results on
 * the same classes plus a cut-down 153 slice. Full checks: test117-js.js, test_gpu.js.
 *   node test-quick.js [--cpu-only]      (serves this directory on 127.0.0.1:8768 for the browser part)
 */
"use strict";
const fs = require("fs"), path = require("path"), http = require("http"), { fork } = require("child_process");
const { lp9pWork } = require("./lp9p-work.js");
if (process.argv[2] === "child") { global.progress = () => {}; process.on("message", async (s) => process.send(await lp9pWork(s))); return; }
const KEYS = ["statesSmall", "statesBig", "survSmall", "passBig"];
const same = (g, r) => KEYS.every(k => g[k] === r[k]) && JSON.stringify(g.pairs) === JSON.stringify(r.pairs);
const reps13 = fs.readFileSync(path.join(__dirname, "reps13.txt"), "utf8").trim().split("\n"), ref117 = JSON.parse(fs.readFileSync(path.join(__dirname, "ref117.json"), "utf8"));
const c117 = (cls) => { const [X, Y] = reps13[cls].split(" "); return { tag: `117 class ${cls}`, slice: { cls, p: 13, X, Y, top: [] }, ref: ref117[cls] }; };
const cases = [187, 25, 50, 125].map(c117);
{ // 153 class 12 (smallest small family, 3^15) with its large family cut to 3^11 by fixing more top phases
  const { plan } = require("./plan9p.js"), s = plan(17, path.join(__dirname, "reps17.txt")).find(x => x.cls === 12);
  cases.push({ tag: "153 class 12, cut", slice: { cls: 12, p: 17, X: s.X, Y: s.Y, top: s.top.concat([0, 1, 2, 0, 1, 2, 0]) } });
}
const cpu = (list) => new Promise((done) => {   // one process per case, in parallel
  const out = new Array(list.length); let left = list.length;
  list.forEach((c, i) => { const ch = fork(__filename, ["child"]); ch.on("message", (r) => { out[i] = r; ch.kill(); if (--left === 0) done(out); }); ch.send(c.slice); });
});
(async () => {
  let t = Date.now(), bad = 0;
  const got = await cpu(cases);
  cases.forEach((c, i) => {
    if (c.ref && !same(got[i], c.ref)) { bad++; console.log(`DIFF cpu ${c.tag}`); }
    if (!c.ref) c.ref = got[i];   // fresh reference for the GPU
  });
  const pair = got[0].pairs.length === 1;
  console.log(`cpu: ${cases.length} slices in ${((Date.now() - t) / 1000).toFixed(1)} s, ${bad} different, pair in class 187: ${pair}`);
  if (bad || !pair) { console.log("FAIL"); process.exit(1); }
  if (process.argv.includes("--cpu-only")) { console.log("PASS (cpu only)"); return; }

  const files = { "/lp9p-work.js": path.join(__dirname, "lp9p-work.js"), "/test_gpu.html": path.join(__dirname, "test_gpu.html") };
  const srv = http.createServer((q, r) => {
    if (q.url.startsWith("/quick.json")) { r.writeHead(200, { "Content-Type": "application/json" }); return r.end(JSON.stringify(cases)); }
    const f = files[q.url.split("?")[0]]; if (!f) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { "Content-Type": f.endsWith(".js") ? "application/javascript" : "text/html" }); r.end(fs.readFileSync(f));
  }).listen(8768, "127.0.0.1");
  const puppeteer = require("puppeteer-core");
  const b = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan,WebGPU", "--use-angle=metal", "--no-sandbox"], protocolTimeout: 0 });
  const page = await b.newPage(); let result = null; t = Date.now();
  page.on("console", m => { const s = m.text(); if (/^(DIFF|adapter|error|RESULT|\d+ slices)/.test(s)) console.log("gpu: " + s); if (s.startsWith("RESULT ")) result = s.slice(7); });
  await page.goto("http://127.0.0.1:8768/test_gpu.html?cases=quick.json");
  while (!result && Date.now() - t < 120000) await new Promise(r => setTimeout(r, 200));
  await b.close(); srv.close();
  console.log(result === "PASS" ? "PASS" : "FAIL"); process.exit(result === "PASS" ? 0 : 1);
})();
