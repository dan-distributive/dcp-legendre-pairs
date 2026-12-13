/* The LP(9p) stage-L slice plan, deterministic: slice n of a plan always names the same work.
 * Per class, fix top phases of the larger lift family until its share
 * is at most max(3^small, 1e9) states. bigIsA says which row is the larger family (lp9p-work.js
 * makes the same choice), so callers can tell a-row survivors from b-row ones. */
"use strict";
const fs = require("fs");
function plan(p, repsPath) {
  const L = 9 * p, M = 3 * p, VAL = { a: -3, b: -1, c: 1, d: 3 };
  const gcd = (a, b) => { while (b) { const t = a % b; a = b; b = t; } return a; };
  let U = 0; for (let u = 2; u < L; u++) if (gcd(u, L) === 1 && u % p === p - 1 && u % 9 === 1) { U = u; break; }
  const nv = (s) => { const seen = new Set(); let n = 0; for (let j = 0; j < M; j++) { if (Math.abs(VAL[s[j]]) !== 1 || seen.has(j)) continue; const jp = ((U * j) % L) % M; seen.add(j); seen.add(jp); n++; } return n; };
  const out = [];
  fs.readFileSync(repsPath, "utf8").trim().split("\n").forEach((line, cls) => {
    const [X, Y] = line.split(" "), a = nv(X), b = nv(Y), nb = Math.max(a, b) - 2, ns = Math.min(a, b) - 1;
    let t = 0; while (3 ** (nb - t) > Math.max(3 ** ns, 1e9)) t++;
    for (let c = 0; c < 3 ** t; c++) {
      const top = []; let x = c; for (let d = 0; d < t; d++) { top.push(x % 3); x = Math.floor(x / 3); }
      out.push({ n: out.length, id: `${cls}:${top.join("")}`, cls, p, X, Y, top, bigIsA: a >= b, states: 3 ** ns + 3 ** (nb - t) });
    }
  });
  return out;
}
module.exports = { plan };
