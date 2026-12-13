#!/usr/bin/env node
/* @file deploy-census.js  Operator deploy of LP(153) census slices through the relay (MODE=census).
 * @author Dan Desjardins (with Claude)
 * @date 2026-11-17
 *
 * Why: census slices return their records (up to a few MB each) to the relay, which buckets them for the final
 * join, so results go to the relay through job.setResultStorage, as on the public page. This script reserves the
 * next free patches with the relay's operator token, deploys the relay's own /workfn on them, and tags the
 * reservation with the job id and price so the page shows the work and the pool counts it. Progress is on the
 * relay (/status) and the page. Pays from ~/.dcp/default.keystore; DCP_IDENTITY_KEY overrides the identity.
 *
 *   node deploy-census.js --count 2000 [--from 0] [--price 6.1] [--mode cpu|gpu] [--group legendre153:jointhehunt|public|key[:secret]]
 *                         [--relay https://relay1.legendre153.dcp.dev] [--who Distributive] [--dry-run]
 * The token comes from $TOKEN or relay/relay.env. Keep the legendre153 group (the default): its workers
 * allow the relay origin for result uploads, public workers do not.
 */
"use strict";
const fs = require("fs"), path = require("path");
const args = (() => { const a = { count: 2000, from: 0, price: 6.1, group: "legendre153:jointhehunt", relay: "https://relay1.legendre153.dcp.dev", who: "Distributive", mode: "cpu" }; const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i++) { const k = v[i].replace(/^--/, ""); if (k === "dry-run") a.dry = true; else a[k] = v[++i]; }
  a.count = +a.count; a.from = +a.from; a.price = +a.price; return a; })();
const TOKEN = process.env.TOKEN || (() => { try { return /^TOKEN=(.*)$/m.exec(fs.readFileSync(path.join(__dirname, "relay", "relay.env"), "utf8"))[1].trim(); } catch (e) { return ""; } })();
const get = async (p) => { const r = await fetch(args.relay + p); if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`); return r; };
const post = async (p, body) => { const r = await fetch(args.relay + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw new Error(`${p}: ${r.status} ${JSON.stringify(j)}`); return j; };

async function main() {
  if (!TOKEN) throw new Error("no relay token: set TOKEN or relay/relay.env");
  const st = await (await get("/status")).json();
  if (st.mode !== "census") throw new Error(`relay ${args.relay} is in ${st.mode || "lift"} mode, not census`);
  const { patches } = await (await get(`/free?from=${args.from}&count=${args.count}`)).json();
  console.log(`relay ${st.relay}: ${st.sides.A.slices}/${st.oracle.A.total} slices done; ${patches.length} free patches from ${args.from}` +
              ` (${patches[0]}..${patches[patches.length - 1]}), ${args.price} DCC/slice, max ${(patches.length * args.price).toLocaleString()} DCC, group ${args.group}`);
  if (args.dry || !patches.length) return;

  const rsv = await post("/reserve", { patches, who: args.who, token: TOKEN });
  console.log(`reservation ${rsv.id}: ${rsv.slices.length} slices`);
  const src = await (await get("/workfn")).text();
  try {
    await require("dcp-client").init("https://scheduler.distributed.computer");
    const compute = require("dcp/compute");
    if (process.env.DCP_IDENTITY_KEY) await require("dcp/identity").set(process.env.DCP_IDENTITY_KEY);
    const job = compute.for(rsv.slices, src, [153, args.mode]);
    job.public = { name: "💎 Legendre pairs 153", description: `parent census, ${rsv.slices.length} ${args.mode.toUpperCase()} slices`, link: "https://legendre153.dcp.dev/" };
    if (args.mode === "gpu") job.requirements.environment = { webgpu: true };
    if (args.group !== "public") { const [attachKey, attachSecret] = args.group.split(":"); job.computeGroups = [attachSecret ? { attachKey, attachSecret } : { attachKey }]; }
    job.setResultStorage(`${args.relay}/result`, { elementType: "lp153", token: rsv.token });
    job.on("accepted", async () => {
      console.log(`job ${job.id} accepted`);
      await post("/reservation", { id: rsv.id, token: rsv.token, job: job.id, price: args.price }).catch(e => console.error("tagging the reservation:", e.message));
    });
    let n = 0;
    job.on("result", () => { if (++n % 100 === 0) console.log(`[${new Date().toISOString().slice(11, 19)}] ${n}/${rsv.slices.length} slices`); });
    job.on("error", (e) => console.error("job error:", e && (e.message || e)));
    await job.exec(args.price);
    console.log(`done: ${n} slices`);
  } catch (e) {
    await post("/release", { id: rsv.id, token: TOKEN, reason: "deploy failed" }).catch(() => {});
    throw e;
  }
}
main().catch((e) => { console.error(e.message || e); process.exit(1); });
