#!/usr/bin/env node
/* @file test-census-relay.js  End to end through the relay in census mode, without DCP.
 * @author Dan Desjardins (with Claude)
 * @date 2026-11-17
 *
 * Why: checks the path a visitor's job takes: reserve patches, run the served /workfn on the reserved slices,
 * POST each result urlencoded with the reservation token (as DCP's setResultStorage does), then compare the
 * relay's records/*.bin with `lp9c enum` over the same ranges. Also checks that a duplicate gets 200.
 *   node test-census-relay.js [path/to/lp9c]     (p = 13, port 8768, ~30 s)
 */
"use strict";
const { spawn, execFileSync } = require("child_process"), fs = require("fs"), os = require("os"), path = require("path"), qs = require("querystring");
const BIN = process.argv[2] || path.join(__dirname, "lp9c"), PORT = 8768, TOKEN = "test-token", URL0 = `http://127.0.0.1:${PORT}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), "relayc-"));
const srv = spawn(process.execPath, [path.join(__dirname, "relay", "server.js")], { env: Object.assign({}, process.env, { MODE: "census", P: "13", PORT: String(PORT), TOKEN, DATA_DIR: data }), stdio: ["ignore", "pipe", "inherit"] });
const ready = new Promise((res) => srv.stdout.on("data", (b) => { if (/listening/.test(String(b))) res(); }));
const post = (p, body, form) => fetch(URL0 + p, { method: "POST", headers: { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json" }, body: form ? qs.stringify(body) : JSON.stringify(body) }).then(r => r.json().then(j => [r.status, j]));
const sorted = (buf) => { const r = []; for (let i = 0; i < buf.length; i += 16) r.push(buf.subarray(i, i + 16).toString("hex")); return r.sort(); };
(async () => {
  await ready;
  const st = await (await fetch(URL0 + "/status")).json();
  if (st.mode !== "census") throw new Error("relay not in census mode");
  const [, rv] = await post("/reserve", { patches: [1, 2, 3], who: "test" });
  const src = await (await fetch(URL0 + "/workfn")).text(), fn = new Function("return " + src)();
  let ranges = [];
  for (const s of rv.slices) {
    const r = await fn(s, 117, "cpu");
    const [code, j] = await post("/result", { elementType: "result", element: String(s.n), contentType: "application/json", content: JSON.stringify(r), token: rv.token }, true);
    if (code !== 200 || !j.stored) throw new Error(`slice ${s.n}: ${code} ${JSON.stringify(j)}`);
    ranges.push([s.from, s.to]);
    if (s === rv.slices[0]) { const [c2, j2] = await post("/result", { content: JSON.stringify(r), token: rv.token }, true); if (c2 !== 200 || j2.outcome !== "duplicate") throw new Error("duplicate not 200"); }
  }
  const got = Buffer.concat(fs.readdirSync(path.join(data, "records")).map(f => fs.readFileSync(path.join(data, "records", f))));
  const want = Buffer.concat(ranges.map(([a, b]) => { const f = path.join(data, "c.bin"); execFileSync(BIN, ["enum", "13", "B", "10", "19", String(a), String(b), f], { stdio: "ignore" }); return fs.readFileSync(f); }));
  const A = sorted(got), B = sorted(want), same = A.length === B.length && A.every((x, i) => x === B[i]);
  const st2 = await (await fetch(URL0 + "/status")).json();
  console.log(`${rv.slices.length} slices through the relay, ${A.length} records stored, lp9c ${B.length}; status slices ${st2.sides.A.slices}, records ${st2.sides.A.records}`);
  srv.kill(); fs.rmSync(data, { recursive: true, force: true });
  if (!same || st2.sides.A.records !== A.length) { console.log("FAIL"); process.exit(1); }
  console.log("PASS: relay census mode stores exactly lp9c's records");
})().catch((e) => { console.error(e); srv.kill(); process.exit(1); });
