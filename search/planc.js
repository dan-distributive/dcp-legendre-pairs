/* @file planc.js  Deterministic slice plan for the LP(9p) parent census (high side on DCP).
 * @author Dan Desjardins (with Claude)
 * @date 2026-11-17
 *
 * Why: canonical outers are spread unevenly over the raw outer indices, so slices are cut from the block
 * counts of `lp9c plan` (census17B.blocks.txt) to about TARGET canonical outers each: small blocks are
 * merged, large ones split into equal raw ranges. Slice n always names the same range.
 */
"use strict";
const fs = require("fs"), path = require("path");
const CENSUS = {
  13: { kind: "B", lo: 10, hi: 19, block: 10000, blocks: "census13B.blocks.txt" },   // tests only
  17: { kind: "B", lo: 13, hi: 25, block: 100000, blocks: "census17B.blocks.txt" },
};
function planc(p, target = 2000) {
  const c = CENSUS[p]; if (!c) throw new Error("no census plan for p=" + p);
  const rows = fs.readFileSync(path.join(__dirname, c.blocks), "utf8").trim().split("\n").map(l => l.split(" ").map(Number));
  const out = [], push = (from, to, outers, states) => out.push({ n: out.length, id: `c${out.length}`, p, kind: c.kind, lo: c.lo, hi: c.hi, from, to, outers, states });
  let acc = null;
  for (const [b, cnt, w] of rows) {
    if (!cnt) continue;
    const from = b * c.block, to = from + c.block;
    if (cnt > 1.5 * target) {
      if (acc) { push(acc.from, acc.to, acc.outers, acc.states); acc = null; }
      const k = Math.round(cnt / target);
      for (let i = 0; i < k; i++) push(from + Math.floor(c.block * i / k), from + Math.floor(c.block * (i + 1) / k), Math.round(cnt / k), w / k);
      continue;
    }
    if (acc && acc.to !== from) { push(acc.from, acc.to, acc.outers, acc.states); acc = null; }   // keep slices contiguous
    if (!acc) acc = { from, to, outers: 0, states: 0 };
    acc.to = to; acc.outers += cnt; acc.states += w;
    if (acc.outers >= target) { push(acc.from, acc.to, acc.outers, acc.states); acc = null; }
  }
  if (acc) push(acc.from, acc.to, acc.outers, acc.states);
  return out;
}
module.exports = { planc };
if (require.main === module) {
  const pl = planc(+(process.argv[2] || 17));
  const st = pl.reduce((a, s) => a + s.states, 0), ou = pl.reduce((a, s) => a + s.outers, 0);
  console.log(`${pl.length} slices, ${ou} canonical outers, ${st.toExponential(3)} nominal states; outers/slice min ${Math.min(...pl.map(s => s.outers))} max ${Math.max(...pl.map(s => s.outers))}`);
}
