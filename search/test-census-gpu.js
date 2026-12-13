#!/usr/bin/env node
/* @file test-census-gpu.js  The WebGPU census path returns exactly the CPU path's records (headless Chrome).
 * @author Dan Desjardins (with Claude)
 * @date 2026-11-17
 *
 * Why: the GPU walks in f32 with widened bounds and the host re-checks hits in f64; this proves the two paths
 * agree record for record, and times both on a real 153 slice range for the GPU-hours estimate.
 *   NODE_PATH=<dir with puppeteer-core> node test-census-gpu.js [--timing] [--slice n,m]   (port 8769, ~1 min)
 */
"use strict";
const fs = require("fs"), path = require("path"), http = require("http");
const cases = [
  { p: 5, kind: "B", lo: 4, hi: 7, from: 0, to: 1200 },
  { p: 13, kind: "B", lo: 10, hi: 19, from: 4000000, to: 4040000 },
  { p: 13, kind: "A", lo: 0, hi: 9, from: 1000000, to: 1400000 },
  { p: 17, kind: "B", lo: 13, hi: 25, from: 340012345, to: 340013345 },
];
const timing = process.argv.includes("--timing");
const si = process.argv.indexOf("--slice");
if (si > 0) { const pl = require("./planc.js").planc(17); cases.length = 0; for (const n of process.argv[si + 1].split(",")) { const x = pl[+n]; cases.push({ p: 17, kind: x.kind, lo: x.lo, hi: x.hi, from: x.from, to: x.to }); } }
if (timing) cases.push({ p: 17, kind: "B", lo: 13, hi: 25, from: 340012345, to: 340052345, timing: true });
const PAGE = `<!doctype html><meta charset="utf-8"><script src="/lp9c-work.js"></script><script>
(async () => {
  const cases = await (await fetch("/cases.json")).json();
  const ad = navigator.gpu && await navigator.gpu.requestAdapter(); if (!ad) { console.log("RESULT no-webgpu"); return; }
  const device = await ad.requestDevice();
  console.log("adapter " + (ad.info ? ad.info.vendor + " " + ad.info.architecture : "?"));
  const key = (b64) => { const s = atob(b64), out = []; for (let i = 0; i < s.length; i += 16) out.push(s.slice(i, i + 16)); return out.sort().join(""); };
  let bad = 0;
  for (const c of cases) {
    let t = performance.now(); const g = await lp9cWork(c, { device }); const tg = performance.now() - t;
    t = performance.now(); const r = await lp9cWork(c, {}); const tc = performance.now() - t;
    const same = key(g.recs) === key(r.recs) && g.kept === r.kept && g.psd === r.psd && g.outers === r.outers;
    if (!same) bad++;
    console.log((same ? "ok   " : "DIFF ") + "p=" + c.p + " " + c.kind + " [" + c.from + "," + c.to + "): outers " + r.outers + ", kept cpu " + r.kept + " gpu " + g.kept + ", cpu " + tc.toFixed(0) + " ms, gpu " + tg.toFixed(0) + " ms");
  }
  console.log("RESULT " + (bad ? "FAIL" : "PASS"));
})().catch(e => console.log("RESULT error " + e.message));
</script>`;
const srv = http.createServer((q, r) => {
  const u = q.url.split("?")[0];
  if (u === "/cases.json") { r.writeHead(200, { "Content-Type": "application/json" }); return r.end(JSON.stringify(cases)); }
  if (u === "/lp9c-work.js") { r.writeHead(200, { "Content-Type": "application/javascript" }); return r.end(fs.readFileSync(path.join(__dirname, "lp9c-work.js"))); }
  r.writeHead(200, { "Content-Type": "text/html" }); r.end(PAGE);
}).listen(8769, "127.0.0.1");
(async () => {
  const puppeteer = require("puppeteer-core");
  const b = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan,WebGPU", "--use-angle=metal", "--no-sandbox"], protocolTimeout: 0 });
  const page = await b.newPage(); let result = null;
  page.on("console", m => { const s = m.text(); console.log(s); if (s.startsWith("RESULT ")) result = s.slice(7); });
  page.on("pageerror", e => console.log("pageerror " + e.message));
  await page.goto("http://127.0.0.1:8769/");
  const t = Date.now(); while (!result && Date.now() - t < 30 * 60 * 1000) await new Promise(r => setTimeout(r, 250));
  await b.close(); srv.close();
  process.exit(result === "PASS" ? 0 : 1);
})();
