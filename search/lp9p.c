/* Prescribed-compression Legendre pairs of length L = 9p fixed by a multiplier.
 *
 * Family (after Blackthorn 2026, LP(117)): rows a, b of length L with 9-compressions
 * A = delta + 3 chi_p and B = delta - 3 chi_p (chi_p the quadratic character mod p), and
 * a_{ui} = a_i, b_{ui} = b_i for the unit u with u = -1 (mod p), u = 1 (mod 9).
 *
 *   lp9p parents P [out]          stage P: normalized 3-compression pairs (X, Y)
 *   lp9p lifts   P parents [out]  stage L: u-invariant lifts of each parent pair, joined on exact PAF
 *
 * Stage P. X = comp_{3p}(a) has columns r (entries j = r mod p, ordered by j mod 3); u maps
 * column r to -r, so columns r and -r coincide and a row is fixed by column 0 and columns
 * 1..(p-1)/2 (10 choices each for sum +-3, 12 for column 0's sum 1). Up to the reduction of the
 * equivalence group, column 0 is (-1,-1,3) in X and (-1,1,1) or (-3,1,3) in Y (Blackthorn's
 * mod-16 norm lemma, which holds for p = 13 and p = 17). Each row is filtered by
 * PSD_X(k) <= 2L + 2 at every k, then rows are joined on PAF: PAF_X(s) + PAF_Y(s) = -6 (s != 0),
 * 2L - 4 (s = 0).
 *
 * Stage L. A lift of X puts the odd element of every fiber {j, j+3p, j+6p} with X_j = +-1 at a
 * phase z_j; u-invariance ties z_{uj} = z_j + q_j, leaving one phase per orbit {j, uj}. The
 * kernel K = <shift a by 3p, shift b by 3p, common decimation by 1+3p> ~ (Z/3)^3 fixes the
 * compressions and acts freely, so two phases of a and one of b are set to 0. Lifts are filtered
 * by PSD_a(k) <= 2L + 2 at every k not divisible by 3 and joined on exact PAF; every match is
 * re-checked as a Legendre pair.
 */
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _OPENMP
#include <omp.h>
#endif

#define MAXP 31
#define MAXM (3 * MAXP)
#define MAXL (9 * MAXP)
static int P, L, M, U, H;            /* H = (p-1)/2 */
static int chi[MAXP], posj[MAXP][3];  /* posj[r][t]: the j < M with j = r (mod p), j = t (mod 3) */

static int gcd(int a, int b) { while (b) { int t = a % b; a = b; b = t; } return a; }
static void setup(int p) {
  P = p; L = 9 * p; M = 3 * p; H = (p - 1) / 2;
  for (int r = 0; r < p; r++) chi[r] = 0;
  for (int x = 1; x < p; x++) chi[(x * x) % p] = 1;
  for (int r = 1; r < p; r++) if (!chi[r]) chi[r] = -1;
  for (int j = 0; j < M; j++) posj[j % p][j % 3] = j;
  U = 0; for (int u = 2; u < L; u++) if (gcd(u, L) == 1 && u % p == p - 1 && u % 9 == 1) { U = u; break; }
  if (!U) { fprintf(stderr, "no multiplier for p=%d\n", p); exit(1); }
}

/* column triples from {-3,-1,1,3} with a given sum */
static int nopt[3]; static int opt[3][16][3];   /* index 0: sum 1, 1: sum 3, 2: sum -3 */
static void build_opts(void) {
  const int v[4] = { -3, -1, 1, 3 }, sums[3] = { 1, 3, -3 };
  for (int s = 0; s < 3; s++) { nopt[s] = 0;
    for (int a = 0; a < 4; a++) for (int b = 0; b < 4; b++) for (int c = 0; c < 4; c++)
      if (v[a] + v[b] + v[c] == sums[s]) { opt[s][nopt[s]][0] = v[a]; opt[s][nopt[s]][1] = v[b]; opt[s][nopt[s]][2] = v[c]; nopt[s]++; } }
}
static const char ENC[4] = { 'a', 'b', 'c', 'd' };   /* -3 -1 1 3 */
static char enc(int x) { return ENC[(x + 3) / 2]; }
static int dec(char c) { return 2 * (c - 'a') - 3; }

/* ---------------- stage P ---------------- */
typedef struct { uint64_t h; int32_t code; } Key;
static uint64_t mix(uint64_t h, int64_t v) { h ^= (uint64_t)(v + 1000003); h *= 0x100000001b3ULL; h ^= h >> 29; return h; }
static int cmpkey(const void *a, const void *b) { const Key *x = a, *y = b; return x->h < y->h ? -1 : x->h > y->h; }

/* build a symmetric row from column-0 triple and the choice code (base 10 digits for columns 1..H) */
static void row_from(int *X, const int *col0, int code, int sign /* +1: A sums, -1: B sums */) {
  for (int t = 0; t < 3; t++) X[posj[0][t]] = col0[t];
  for (int r = 1; r <= H; r++) {
    int c = code % 10; code /= 10;
    int s = sign * 3 * chi[r] > 0 ? 1 : 2;   /* column sum +3 or -3 */
    for (int t = 0; t < 3; t++) { X[posj[r][t]] = opt[s][c][t]; X[posj[P - r][t]] = opt[s][c][t]; }
  }
}
static void paf_vec(const int *X, int n, int *out, int count) { for (int s = 0; s < count; s++) { int t = 0; for (int i = 0; i < n; i++) t += X[i] * X[(i + s) % n]; out[s] = t; } }

typedef struct { Key *k; long n, cap; } KeyVec;
static void push(KeyVec *v, Key k) { if (v->n == v->cap) { v->cap = v->cap ? 2 * v->cap : 1 << 16; v->k = realloc(v->k, v->cap * sizeof(Key)); } v->k[v->n++] = k; }

/* enumerate one row kind, filter by PSD, collect keys (PAF vector, or target - PAF for Y) */
static long enum_row(const int *col0, int sign, int complement, KeyVec *out) {
  const int NF = (M - 1) / 2, NS = (M - 1) / 2 + 1; const double lim = 2.0 * L + 2 + 1e-6;
  /* contributions to the DFT at k = 1..NF: column 0 fixed, column r choice c (with its mirror) */
  static double base_r[MAXM], base_i[MAXM];
  static double con_r[MAXP][16][MAXM], con_i[MAXP][16][MAXM];
  for (int k = 1; k <= NF; k++) { double sr = 0, si = 0; for (int t = 0; t < 3; t++) { int j = posj[0][t]; double a = -2 * M_PI * k * j / M; sr += col0[t] * cos(a); si += col0[t] * sin(a); } base_r[k] = sr; base_i[k] = si; }
  for (int r = 1; r <= H; r++) { int s = sign * 3 * chi[r] > 0 ? 1 : 2;
    for (int c = 0; c < nopt[s]; c++) for (int k = 1; k <= NF; k++) { double sr = 0, si = 0;
      for (int t = 0; t < 3; t++) for (int m = 0; m < 2; m++) { int j = m ? posj[P - r][t] : posj[r][t]; double a = -2 * M_PI * k * j / M; sr += opt[s][c][t] * cos(a); si += opt[s][c][t] * sin(a); }
      con_r[r][c][k] = sr; con_i[r][c][k] = si; } }
  long total = 1; for (int r = 1; r <= H; r++) total *= 10;
  long kept = 0;
#pragma omp parallel
  {
    KeyVec local = { 0 };
    int X[MAXM], pv[MAXM];
#pragma omp for schedule(dynamic, 4096) reduction(+:kept)
    for (long code = 0; code < total; code++) {
      int digits[MAXP]; long c = code; for (int r = 1; r <= H; r++) { digits[r] = c % 10; c /= 10; }
      int ok = 1;
      for (int k = 1; k <= NF && ok; k++) { double sr = base_r[k], si = base_i[k]; for (int r = 1; r <= H; r++) { sr += con_r[r][digits[r]][k]; si += con_i[r][digits[r]][k]; } if (sr * sr + si * si > lim) ok = 0; }
      if (!ok) continue;
      row_from(X, col0, (int)code, sign);
      paf_vec(X, M, pv, NS);
      uint64_t h = 1469598103934665603ULL;
      for (int s = 0; s < NS; s++) { int v = complement ? (s == 0 ? 2 * L - 4 : -6) - pv[s] : pv[s]; h = mix(h, v); }
      push(&local, (Key){ h, (int32_t)code }); kept++;
    }
#pragma omp critical
    { for (long i = 0; i < local.n; i++) push(out, local.k[i]); }
    free(local.k);
  }
  return kept;
}

/* least image of a parent pair (X, Y) under the group acting on 3-compressions: a common unit w mod M
 * (rows swap when chi(w) = -1, since that exchanges the prescribed compressions), independent reversals
 * and independent shifts by 0, p, 2p. Pairs with the same least image are equivalent; their lifts are too. */
static void least_image(const int *X, const int *Y, char *out) {
  char best[2 * MAXM + 2] = { 0 }, cur[2 * MAXM + 2]; int have = 0;
  for (int w = 1; w < M; w++) {
    if (gcd(w, M) != 1) continue;
    int swap = chi[w % P] < 0;
    for (int r1 = 0; r1 < 2; r1++) for (int r2 = 0; r2 < 2; r2++) for (int c1 = 0; c1 < 3; c1++) for (int c2 = 0; c2 < 3; c2++) {
      for (int j = 0; j < M; j++) {
        int jx = (int)(((long)w * (r1 ? M - j : j) + (long)c1 * P) % M), jy = (int)(((long)w * (r2 ? M - j : j) + (long)c2 * P) % M);
        int x = X[jx % M], y = Y[jy % M];
        if (swap) { cur[j] = enc(y); cur[M + 1 + j] = enc(x); } else { cur[j] = enc(x); cur[M + 1 + j] = enc(y); }
      }
      cur[M] = ' '; cur[2 * M + 1] = 0;
      if (!have || strcmp(cur, best) < 0) { strcpy(best, cur); have = 1; }
    }
  }
  strcpy(out, best);
}
typedef struct { char key[2 * MAXM + 2]; char pair[2 * MAXM + 2]; } Orb;
static int cmporb(const void *a, const void *b) { return strcmp(((const Orb *)a)->key, ((const Orb *)b)->key); }

static int run_parents(const char *outpath) {
  const int col0X[3] = { -1, -1, 3 }, col0Y[2][3] = { { -1, 1, 1 }, { -3, 1, 3 } };
  KeyVec KX = { 0 }, KY[2] = { { 0 }, { 0 } };
  long nx = enum_row(col0X, +1, 0, &KX);
  long ny0 = enum_row(col0Y[0], -1, 1, &KY[0]), ny1 = enum_row(col0Y[1], -1, 1, &KY[1]);
  fprintf(stderr, "p=%d L=%d u=%d: rows passing PSD: X %ld, Y(-1,1,1) %ld, Y(-3,1,3) %ld of 10^%d each\n", P, L, U, nx, ny0, ny1, H);
  qsort(KX.k, KX.n, sizeof(Key), cmpkey);
  long pairs[2] = { 0, 0 }; long norb_cap = 1024, nall = 0; Orb *all = malloc(norb_cap * sizeof(Orb));
  for (int kind = 0; kind < 2; kind++) {
    qsort(KY[kind].k, KY[kind].n, sizeof(Key), cmpkey);
    long i = 0, j = 0;
    while (i < KX.n && j < KY[kind].n) {
      if (KX.k[i].h < KY[kind].k[j].h) { i++; continue; } if (KX.k[i].h > KY[kind].k[j].h) { j++; continue; }
      long i2 = i, j2 = j; while (i2 < KX.n && KX.k[i2].h == KX.k[i].h) i2++; while (j2 < KY[kind].n && KY[kind].k[j2].h == KY[kind].k[j].h) j2++;
      for (long x = i; x < i2; x++) for (long y = j; y < j2; y++) {
        int X[MAXM], Y[MAXM], px[MAXM], py[MAXM], good = 1;
        row_from(X, col0X, KX.k[x].code, +1); row_from(Y, col0Y[kind], KY[kind].k[y].code, -1);
        paf_vec(X, M, px, M); paf_vec(Y, M, py, M);
        for (int s = 0; s < M; s++) if (px[s] + py[s] != (s == 0 ? 2 * L - 4 : -6)) { good = 0; break; }
        if (!good) continue;
        if (nall == norb_cap) { norb_cap *= 2; all = realloc(all, norb_cap * sizeof(Orb)); }
        for (int t = 0; t < M; t++) { all[nall].pair[t] = enc(X[t]); all[nall].pair[M + 1 + t] = enc(Y[t]); }
        all[nall].pair[M] = ' '; all[nall].pair[2 * M + 1] = 0;
        least_image(X, Y, all[nall].key); nall++; pairs[kind]++;
      }
      i = i2; j = j2;
    }
  }
  fprintf(stderr, "normalized parent pairs: %ld (Y column 0 (-1,1,1): %ld, (-3,1,3): %ld)\n", pairs[0] + pairs[1], pairs[0], pairs[1]);
  /* one normalized representative per equivalence class, in the order of the least images */
  qsort(all, nall, sizeof(Orb), cmporb);
  FILE *f = outpath ? fopen(outpath, "w") : stdout; long norb = 0, sizes[64] = { 0 };
  for (long i = 0; i < nall;) { long j = i; while (j < nall && !strcmp(all[j].key, all[i].key)) j++; fprintf(f, "%s\n", all[i].pair); if (j - i < 64) sizes[j - i]++; norb++; i = j; }
  if (outpath) fclose(f);
  fprintf(stderr, "equivalence classes: %ld (", norb); for (int k = 1; k < 64; k++) if (sizes[k]) fprintf(stderr, " %ld of size %d", sizes[k], k); fprintf(stderr, " normalized pairs each )\n");
  free(all);
  return 0;
}

/* ---------------- stage L ---------------- */
typedef struct { int nv, rep[MAXM], part[MAXM], q[MAXM], sgn[MAXM]; int base[MAXL]; } Lift;

/* phase variables of a row X: one per orbit {j, uj mod M} of free fibers */
static void lift_setup(const int *X, Lift *lf) {
  int seen[MAXM] = { 0 }; lf->nv = 0;
  for (int j = 0; j < M; j++) { int s = X[j] > 0 ? 1 : -1; for (int z = 0; z < 3; z++) lf->base[j + M * z] = (abs(X[j]) == 3) ? s : X[j]; }
  for (int j = 0; j < M; j++) {
    if (abs(X[j]) != 1 || seen[j]) continue;
    int uj = (int)(((long)U * j) % L), jp = uj % M, q = (uj - jp) / M;
    seen[j] = seen[jp] = 1;
    lf->rep[lf->nv] = j; lf->part[lf->nv] = jp; lf->q[lf->nv] = q % 3; lf->sgn[lf->nv] = X[j]; lf->nv++;
  }
}
/* sequence for phases z[] (one per variable) */
static void lift_build(const Lift *lf, const int *z, int *a) {
  memcpy(a, lf->base, sizeof(int) * L);
  for (int v = 0; v < lf->nv; v++) {
    a[lf->rep[v] + M * z[v]] = -lf->sgn[v];
    if (lf->part[v] != lf->rep[v]) a[lf->part[v] + M * ((z[v] + lf->q[v]) % 3)] = -lf->sgn[v];
  }
}
typedef struct { uint64_t h; int32_t idx; } LKey;
static int cmplkey(const void *a, const void *b) { const LKey *x = a, *y = b; return x->h < y->h ? -1 : x->h > y->h; }

/* enumerate lifts with variables `fixed[]` held at 0; keep those passing PSD, key them by PAF */
/* lo/hi (optional): window for |D(k)|^2 at each checked frequency; psd_out (optional): survivors' PSDs */
static long lift_enum(const Lift *lf, const int *fixed, int complement, LKey **keys, int **phases, long *nstates,
                      const double *lo, const double *hi, double **psd_out) {
  const int NK = (L - 1) / 2, NS = (L - 1) / 2; const double lim = 2.0 * L + 2 + 1e-6;
  int fv[MAXM], nf = 0; for (int v = 0; v < lf->nv; v++) if (!fixed[v]) fv[nf++] = v;
  long total = 1; for (int i = 0; i < nf; i++) total *= 3;
  *nstates = total;
  /* DFT = base + sum over variables of term(v, z, k) */
  int ks[MAXL], nk = 0; for (int k = 1; k <= NK; k++) if (k % 3) ks[nk++] = k;
  double *br = malloc(sizeof(double) * nk), *bi = malloc(sizeof(double) * nk);
  double *tr = malloc(sizeof(double) * lf->nv * 3 * nk), *ti = malloc(sizeof(double) * lf->nv * 3 * nk);
  int z0[MAXM] = { 0 }, a0[MAXL]; lift_build(lf, z0, a0);
  for (int f = 0; f < nk; f++) { double sr = 0, si = 0; for (int i = 0; i < L; i++) { double an = -2 * M_PI * ((long)ks[f] * i % L) / L; sr += lf->base[i] * cos(an); si += lf->base[i] * sin(an); } br[f] = sr; bi[f] = si; }
  for (int v = 0; v < lf->nv; v++) for (int z = 0; z < 3; z++) for (int f = 0; f < nk; f++) {
    int i1 = lf->rep[v] + M * z; double an = -2 * M_PI * ((long)ks[f] * i1 % L) / L, sr = -2.0 * lf->sgn[v] * cos(an), si = -2.0 * lf->sgn[v] * sin(an);
    if (lf->part[v] != lf->rep[v]) { int i2 = lf->part[v] + M * ((z + lf->q[v]) % 3); double a2 = -2 * M_PI * ((long)ks[f] * i2 % L) / L; sr += -2.0 * lf->sgn[v] * cos(a2); si += -2.0 * lf->sgn[v] * sin(a2); }
    tr[(v * 3 + z) * nk + f] = sr; ti[(v * 3 + z) * nk + f] = si;
  }
  long cap = 1024, n = 0; *keys = malloc(cap * sizeof(LKey)); *phases = malloc(cap * lf->nv * sizeof(int));
  if (psd_out) *psd_out = malloc(cap * nk * sizeof(double));
  double psd[MAXL];
#define INWIN(f, x) (lo ? ((x) >= lo[f] && (x) <= hi[f]) : ((x) <= lim))
  /* Gray-code order over the free variables (one phase moves by one per step). Only the first F
   * frequencies are kept incrementally; the rest are computed from scratch for the rare lift that
   * passes all F, which costs nk * nv once but saves (nk - F) updates on every step. */
  const int F = nk < 8 ? nk : (lo ? 2 : 8);   /* a tight window rejects almost everything at the first frequency */
  int z[MAXM] = { 0 }, dir[MAXM]; for (int i = 0; i < nf; i++) dir[i] = 1;
  double *dr = malloc(sizeof(double) * nk), *di = malloc(sizeof(double) * nk);
  for (int f = 0; f < F; f++) { dr[f] = br[f]; di[f] = bi[f]; for (int v = 0; v < lf->nv; v++) { dr[f] += tr[(v * 3) * nk + f]; di[f] += ti[(v * 3) * nk + f]; } }
  for (long it = 0; it < total; it++) {
    int ok = 1; for (int f = 0; f < F; f++) { double x = dr[f] * dr[f] + di[f] * di[f]; if (!INWIN(f, x)) { ok = 0; break; } psd[f] = x; }
    if (ok) for (int f = F; f < nk && ok; f++) {
      double sr = br[f], si = bi[f]; for (int v = 0; v < lf->nv; v++) { sr += tr[(v * 3 + z[v]) * nk + f]; si += ti[(v * 3 + z[v]) * nk + f]; }
      double x = sr * sr + si * si; if (!INWIN(f, x)) ok = 0; psd[f] = x;
    }
    if (ok) {
      int a[MAXL], pv[MAXL]; lift_build(lf, z, a); paf_vec(a, L, pv, NS + 1);
      uint64_t h = 1469598103934665603ULL; for (int s = 1; s <= NS; s++) h = mix(h, complement ? -2 - pv[s] : pv[s]);
      if (n == cap) { cap *= 2; *keys = realloc(*keys, cap * sizeof(LKey)); *phases = realloc(*phases, cap * lf->nv * sizeof(int)); if (psd_out) *psd_out = realloc(*psd_out, cap * nk * sizeof(double)); }
      (*keys)[n] = (LKey){ h, (int32_t)n }; memcpy(*phases + n * lf->nv, z, sizeof(int) * lf->nv);
      if (psd_out) memcpy(*psd_out + n * nk, psd, sizeof(double) * nk);
      n++;
    }
    int d = 0;   /* reflected ternary Gray step */
    for (; d < nf; d++) {
      int v = fv[d], o = z[v], w = o + dir[d];
      if (w >= 0 && w <= 2) {
        for (int f = 0; f < F; f++) { dr[f] += tr[(v * 3 + w) * nk + f] - tr[(v * 3 + o) * nk + f]; di[f] += ti[(v * 3 + w) * nk + f] - ti[(v * 3 + o) * nk + f]; }
        z[v] = w; break;
      }
      dir[d] = -dir[d];
    }
    if (d == nf) break;
  }
#undef INWIN
  free(br); free(bi); free(tr); free(ti); free(dr); free(di);
  return n;
}

static int run_lifts(const char *parents, const char *outpath) {
  FILE *in = fopen(parents, "r"); if (!in) { perror(parents); return 1; }
  char sx[512], sy[512]; long npar = 0; static char (*px)[MAXM + 1], (*py)[MAXM + 1]; long cap = 0;
  while (fscanf(in, "%511s %511s", sx, sy) == 2) { if (npar == cap) { cap = cap ? 2 * cap : 1024; px = realloc(px, cap * sizeof *px); py = realloc(py, cap * sizeof *py); } strcpy(px[npar], sx); strcpy(py[npar], sy); npar++; }
  fclose(in);
  FILE *f = outpath ? fopen(outpath, "w") : stdout;
  long found = 0, statesA = 0, statesB = 0;
#pragma omp parallel for schedule(dynamic, 1) reduction(+:found, statesA, statesB)
  for (long pi = 0; pi < npar; pi++) {
    int X[MAXM], Y[MAXM]; for (int t = 0; t < M; t++) { X[t] = dec(px[pi][t]); Y[t] = dec(py[pi][t]); }
    Lift la, lb; lift_setup(X, &la); lift_setup(Y, &lb);
    /* K-normalization: a's first variable (shift of a) and a variable whose fiber differs mod 3 (decimation); b's first (shift of b) */
    /* K-normalization (shifts of each row, common decimation): pin two phases (fibers differing mod 3) in
     * the row with more phase variables and one in the other, which makes the larger family 3x smaller */
    int fixa[MAXM] = { 0 }, fixb[MAXM] = { 0 };
    Lift *two = la.nv >= lb.nv ? &la : &lb, *one = two == &la ? &lb : &la; int *f2 = two == &la ? fixa : fixb, *f1 = two == &la ? fixb : fixa;
    if (two->nv) { f2[0] = 1; for (int v = 1; v < two->nv; v++) if ((two->rep[v] - two->rep[0]) % 3) { f2[v] = 1; break; } }
    if (one->nv) f1[0] = 1;
    /* the cheaper side first: if none of its lifts passes, the pair has no solution; otherwise its
     * survivors' PSDs pin the other side to a narrow window (PSD_a + PSD_b = 2L + 2 exactly) */
    long ca = 1, cb = 1; { int fa = 0, fb = 0; for (int v = 0; v < la.nv; v++) fa += !fixa[v]; for (int v = 0; v < lb.nv; v++) fb += !fixb[v]; for (int i = 0; i < fa; i++) ca *= 3; for (int i = 0; i < fb; i++) cb *= 3; }
    int aFirst = ca <= cb, nkk = 0; for (int k = 1; k <= (L - 1) / 2; k++) if (k % 3) nkk++;
    LKey *ka = NULL, *kb = NULL; int *za = NULL, *zb = NULL; long sa = 0, sb = 0, na = 0, nb = 0; double *psd1 = NULL;
    const double tot = 2.0 * L + 2, eps = 1e-6 * tot + 1e-3;
    double lo[MAXL], hi[MAXL];
    if (aFirst) na = lift_enum(&la, fixa, 0, &ka, &za, &sa, NULL, NULL, &psd1);
    else nb = lift_enum(&lb, fixb, 1, &kb, &zb, &sb, NULL, NULL, &psd1);
    long n1 = aFirst ? na : nb;
    if (n1) {
      for (int f = 0; f < nkk; f++) { lo[f] = 1e300; hi[f] = -1e300; for (long i = 0; i < n1; i++) { double t = tot - psd1[i * nkk + f]; if (t < lo[f]) lo[f] = t; if (t > hi[f]) hi[f] = t; } lo[f] -= eps; hi[f] += eps; }
      if (aFirst) nb = lift_enum(&lb, fixb, 1, &kb, &zb, &sb, lo, hi, NULL);
      else na = lift_enum(&la, fixa, 0, &ka, &za, &sa, lo, hi, NULL);
    }
    free(psd1);
    statesA += sa; statesB += sb;
    if (getenv("LP9P_STATS"))
#pragma omp critical
      fprintf(stderr, "class %ld: a %ld/%ld b %ld/%ld survivors/states\n", pi, na, sa, nb, sb);
    qsort(ka, na, sizeof(LKey), cmplkey); qsort(kb, nb, sizeof(LKey), cmplkey);
    for (long i = 0, j = 0; i < na && j < nb;) {
      if (ka[i].h < kb[j].h) { i++; continue; } if (ka[i].h > kb[j].h) { j++; continue; }
      long i2 = i, j2 = j; while (i2 < na && ka[i2].h == ka[i].h) i2++; while (j2 < nb && kb[j2].h == kb[j].h) j2++;
      for (long x = i; x < i2; x++) for (long y = j; y < j2; y++) {
        int a[MAXL], b[MAXL], pa[MAXL], pb[MAXL], good = 1;
        lift_build(&la, za + ka[x].idx * la.nv, a); lift_build(&lb, zb + kb[y].idx * lb.nv, b);
        paf_vec(a, L, pa, L); paf_vec(b, L, pb, L);
        for (int s = 1; s < L; s++) if (pa[s] + pb[s] != -2) { good = 0; break; }
        if (!good) continue;
        char ra[MAXL + 1], rb[MAXL + 1]; for (int t = 0; t < L; t++) { ra[t] = a[t] > 0 ? '+' : '-'; rb[t] = b[t] > 0 ? '+' : '-'; } ra[L] = rb[L] = 0;
#pragma omp critical
        { fprintf(f, "%ld %s %s\n", pi, ra, rb); fflush(f); }
        found++;
      }
      i = i2; j = j2;
    }
    free(ka); free(kb); free(za); free(zb);
  }
  if (outpath) fclose(f);
  fprintf(stderr, "p=%d: %ld parent pairs, lift states A %.3g, B %.3g, Legendre pairs found %ld\n", P, npar, (double)statesA, (double)statesB, found);
  return 0;
}

int main(int argc, char **argv) {
  if (argc < 3) { fprintf(stderr, "usage: lp9p parents P [out] | lp9p lifts P parents [out]\n"); return 2; }
  setup(atoi(argv[2])); build_opts();
  if (!strcmp(argv[1], "parents")) return run_parents(argc > 3 ? argv[3] : NULL);
  if (!strcmp(argv[1], "lifts") && argc > 3) return run_lifts(argv[3], argc > 4 ? argv[4] : NULL);
  fprintf(stderr, "unknown mode\n"); return 2;
}
