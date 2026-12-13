/* @file lp9c.c  Census of prescribed parent pairs of length 3p with no symmetry assumed.
 * @author Dan Desjardins (with Claude)
 * @date 2026-11-17
 *
 * Blackthorn (Zenodo 23679164) showed that no row of a prescribed LP(153) has an affine symmetry, which
 * closes every multiplier family; what is left needs no symmetry at all. A prescribed pair compresses to a
 * parent pair (X, Y) of length M = 3p: X has column sums A (1 at r = 0, 3 chi(r) else), Y has B = -A off 0,
 * PSD_X(k), PSD_Y(k) <= 2L + 2 and PAF_X(s) + PAF_Y(s) = T(s) (2L - 4 at 0, -6 else). If no parent pair
 * exists, no prescribed pair exists.
 *
 * The +-3 entries obey n3(X) + n3(Y) = (3p - 1) / 2 (PAF at 0), which is odd, and the row swap
 * (a, b) -> (b o v, a o v), chi(v) = -1, exchanges the two counts, so we take X as the row with fewer:
 *   low side  = A rows with n3 <= (3p - 3) / 4      (cheap; 8e11 states at p = 17)
 *   high side = B rows with n3 >= (3p + 1) / 4      (the DCP job; ~1.3e15 states at p = 17)
 * Each side is enumerated once per orbit of H = {j -> wj + pc : chi(w) = 1} (order 6 (p-1)/2), which in
 * column coordinates is a rotation of the residue and non-residue columns (powers of g) times S3 on t.
 * A survivor is keyed by the least image of its PAF vector (X) or of T - PAF (Y) under s -> ws, so the two
 * sides meet on the key no matter which multiplier relates them; every key match is checked exactly.
 *
 *   lp9c enum  P A|B n3lo n3hi outerFrom outerTo out.bin   canonical rows passing PSD -> 16-byte records
 *   lp9c join  P low.bin high.bin|highdir [out]            matched parent pairs, exactly checked
 *   lp9c lowjoin P A n3lo n3hi from to highdir low.bin     low side, keeping only keys present in highdir
 *     (the relay's records/ directory): the low side is never stored whole, only its key hits
 *   lp9c sym   P pairs                                     least images (classes) of "X Y" lines
 *   lp9c info  P                                           sizes of the two sides
 *   lp9c plan  P A|B n3lo n3hi block                       canonical outers and nominal states per block
 *
 * Records: uint64 key, uint32 outer, uint32 inner. outer = col0 option + 12 * (residue-column digits),
 * inner = non-residue-column digits, both base 10 with column i at 10^i.
 */
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _OPENMP
#include <omp.h>
#endif

#define MAXP 29
#define MAXM (3 * MAXP)
#define MAXH ((MAXP - 1) / 2)
static int P, M, L, H, NK, NS;          /* NK frequencies k in 1..(M-1)/2 with 3 !| k; NS = (M-1)/2 */
static int chi[MAXP], posj[MAXP][3], colr[2 * MAXH + 1], ks[MAXM];
static int units[64], nunits, halfunits[32], nhalf;   /* units mod M with chi = 1; one of each +-pair */

static int gcd(int a, int b) { while (b) { int t = a % b; a = b; b = t; } return a; }

/* options: cls 0 sum 1 (12), cls 1 sum 3 (10), cls 2 sum -3 (10) */
static int nopt[3], opt[3][12][3], on3[3][12], operm[3][6][12];
static const int PERM[6][3] = { { 0, 1, 2 }, { 0, 2, 1 }, { 1, 0, 2 }, { 1, 2, 0 }, { 2, 0, 1 }, { 2, 1, 0 } };

static void setup(int p) {
  P = p; M = 3 * p; L = 9 * p; H = (p - 1) / 2; NS = (M - 1) / 2;
  for (int r = 0; r < p; r++) chi[r] = 0;
  for (int x = 1; x < p; x++) chi[x * x % p] = 1;
  for (int r = 1; r < p; r++) if (!chi[r]) chi[r] = -1;
  for (int j = 0; j < M; j++) posj[j % p][j % 3] = j;
  int rho = 0;   /* primitive root */
  for (int c = 2; c < p && !rho; c++) { int x = 1, ord = 0; do { x = x * c % p; ord++; } while (x != 1); if (ord == p - 1) rho = c; }
  int g = rho * rho % p;
  colr[0] = 0; for (int i = 0, x = 1; i < H; i++, x = x * g % p) { colr[1 + i] = x; colr[1 + H + i] = x * rho % p; }
  NK = 0; for (int k = 1; k <= NS; k++) if (k % 3) ks[NK++] = k;
  nunits = nhalf = 0;
  for (int w = 1; w < M; w++) if (gcd(w, M) == 1 && chi[w % p] == 1) { units[nunits++] = w; if (w <= M - w) halfunits[nhalf++] = w; }
  const int v[4] = { -3, -1, 1, 3 }, sums[3] = { 1, 3, -3 };
  for (int c = 0; c < 3; c++) { nopt[c] = 0;
    for (int a = 0; a < 4; a++) for (int b = 0; b < 4; b++) for (int d = 0; d < 4; d++) if (v[a] + v[b] + v[d] == sums[c]) {
      int o = nopt[c]++; opt[c][o][0] = v[a]; opt[c][o][1] = v[b]; opt[c][o][2] = v[d]; on3[c][o] = (abs(v[a]) == 3) + (abs(v[b]) == 3) + (abs(v[d]) == 3); } }
  for (int c = 0; c < 3; c++) for (int q = 0; q < 6; q++) for (int o = 0; o < nopt[c]; o++)
    for (int o2 = 0; o2 < nopt[c]; o2++) { int same = 1; for (int t = 0; t < 3; t++) if (opt[c][o2][t] != opt[c][o][PERM[q][t]]) same = 0; if (same) operm[c][q][o] = o2; }
}
/* class of column index i (0..2H) for a row of sign s (+1 A, -1 B) */
static int ccls(int i, int s) { return i == 0 ? 0 : (s * chi[colr[i]] > 0 ? 1 : 2); }

static void digits_of(uint32_t outer, uint32_t inner, int *d) {
  d[0] = outer % 12; outer /= 12;
  for (int i = 0; i < H; i++) { d[1 + i] = outer % 10; outer /= 10; }
  for (int i = 0; i < H; i++) { d[1 + H + i] = inner % 10; inner /= 10; }
}
static void row_of(const int *d, int s, int *X) {
  for (int i = 0; i <= 2 * H; i++) { int c = ccls(i, s); for (int t = 0; t < 3; t++) X[posj[colr[i]][t]] = opt[c][d[i]][t]; }
}
/* image of digit vector d under (rotation e, S3 element q) */
static void image(const int *d, int s, int e, int q, int *out) {
  out[0] = operm[0][q][d[0]];
  for (int i = 0; i < H; i++) { out[1 + i] = operm[ccls(1, s)][q][d[1 + (i + e) % H]]; out[1 + H + i] = operm[ccls(1 + H, s)][q][d[1 + H + (i + e) % H]]; }
}

static void paf(const int *X, int *pv) { for (int s = 0; s <= NS; s++) { int t = 0; for (int i = 0; i < M; i++) t += X[i] * X[(i + s) % M]; pv[s] = t; } }
static int fold(int s) { s %= M; return s <= NS ? s : M - s; }
static int T(int s) { return s == 0 ? 2 * L - 4 : -6; }
/* 3-compression test: the 3-compressions (s0, s1, s2) of a pair have squared norms summing to 2L - 2M + 2
 * ((2.1) with d = 3), so S3 - |s|^2 must be a sum of three odd squares with sum 1 */
static char att3[64 * MAXP * MAXP]; static int S3;
static void setup_att3(void) {
  S3 = 2 * L - 2 * M + 2; memset(att3, 0, sizeof att3);
  for (int a = -M; a <= M; a += 2) for (int b = -M; b <= M; b += 2) { int c = 1 - a - b; if (c >= -M && c <= M) { int q = a * a + b * b + c * c; if (q < (int)sizeof att3) att3[q] = 1; } }
}
static int pass3(const int *X) { int s[3] = { 0, 0, 0 }; for (int j = 0; j < M; j++) s[j % 3] += X[j]; int q = S3 - s[0] * s[0] - s[1] * s[1] - s[2] * s[2]; return q >= 0 && att3[q]; }
/* least image of a PAF-type vector under s -> ws, hashed */
static uint64_t canon_key(const int *v) {
  int best[MAXM], cur[MAXM], have = 0;
  for (int u = 0; u < nhalf; u++) {
    for (int s = 0; s <= NS; s++) cur[s] = v[fold(halfunits[u] * s)];
    int lt = !have; if (have) for (int s = 0; s <= NS; s++) if (cur[s] != best[s]) { lt = cur[s] < best[s]; break; }   /* integer order, as in JS */
    if (lt) { memcpy(best, cur, sizeof(int) * (NS + 1)); have = 1; }
  }
  /* two 32-bit lanes so the JS work function computes the same key */
  uint32_t h1 = 0x811c9dc5u, h2 = 0x9747b28cu;
  for (int s = 0; s <= NS; s++) { uint32_t x = (uint32_t)(best[s] + 100003); h1 = (h1 ^ x) * 0x01000193u; h1 ^= h1 >> 15; h2 = (h2 ^ x) * 0x5bd1e995u; h2 ^= h2 >> 13; }
  uint64_t h = ((uint64_t)h2 << 32) | h1;
  return h;
}

typedef struct { uint64_t key; uint32_t outer, inner; } Rec;
static int cmprec(const void *a, const void *b) { const Rec *x = a, *y = b; return x->key < y->key ? -1 : x->key > y->key; }
static uint64_t *KEYSET; static long NKEYSET;   /* lowjoin: keep only records whose key is here */
static int inkeys(uint64_t k) { long a = 0, b = NKEYSET; while (a < b) { long m = (a + b) / 2; if (KEYSET[m] < k) a = m + 1; else b = m; } return a < NKEYSET && KEYSET[a] == k; }

/* ---------------- enum ---------------- */
static int run_enum(int s, int lo, int hi, uint64_t from, uint64_t to, const char *outpath) {
  const double lim = 2.0 * L + 2 + 1e-6;
  /* contribution of column i option o at frequency f */
  static double cr[2 * MAXH + 1][12][MAXM], ci[2 * MAXH + 1][12][MAXM];
  for (int i = 0; i <= 2 * H; i++) { int c = ccls(i, s);
    for (int o = 0; o < nopt[c]; o++) for (int f = 0; f < NK; f++) { double a = 0, b = 0;
      for (int t = 0; t < 3; t++) { int j = posj[colr[i]][t]; double an = 2 * M_PI * ks[f] * j / M; a += opt[c][o][t] * cos(an); b += opt[c][o][t] * sin(an); }
      cr[i][o][f] = a; ci[i][o][f] = b; } }
  uint64_t pow10h = 1; for (int i = 0; i < H; i++) pow10h *= 10;
  if (to > 12 * pow10h) to = 12 * pow10h;
  FILE *out = fopen(outpath, "wb"); if (!out) { perror(outpath); return 1; }
  long long states = 0, kept = 0, outers = 0, psd_ok = 0; const int count_only = getenv("LP9C_COUNT") != NULL;
  long long byn3[3 * MAXP + 1] = { 0 };
#pragma omp parallel reduction(+:states, kept, outers, psd_ok) reduction(+:byn3[:3 * MAXP + 1])
  {
    Rec *buf = malloc(sizeof(Rec) * 4096); int nb = 0;
#pragma omp for schedule(dynamic, 64)
    for (long long oi = (long long)from; oi < (long long)to; oi++) {
      int d[2 * MAXH + 1], img[2 * MAXH + 1]; digits_of((uint32_t)oi, 0, d);
      int n3o = on3[0][d[0]]; for (int i = 1; i <= H; i++) n3o += on3[ccls(i, s)][d[i]];
      if (n3o > hi || n3o + 3 * H < lo) continue;
      /* outer must be least among its images; record its stabilizer */
      int stab[6 * MAXH][2], nst = 0, skip = 0;
      for (int e = 0; e < H && !skip; e++) for (int q = 0; q < 6 && !skip; q++) {
        if (!e && !q) continue;
        image(d, s, e, q, img);
        int cmp = 0; for (int i = 0; i <= H && !cmp; i++) cmp = (img[i] > d[i]) - (img[i] < d[i]);
        if (cmp < 0) skip = 1; else if (!cmp) { stab[nst][0] = e; stab[nst][1] = q; nst++; }
      }
      if (skip) continue;
      outers++;
      double base_r[MAXM], base_i[MAXM];
      for (int f = 0; f < NK; f++) { double a = 0, b = 0; for (int i = 0; i <= H; i++) { a += cr[i][d[i]][f]; b += ci[i][d[i]][f]; } base_r[f] = a; base_i[f] = b; }
      /* inner: non-residue columns 1+H .. 2H, nested with partial sums and n3 bounds */
      double pr[MAXH + 1][MAXM], pi[MAXH + 1][MAXM]; int n3p[MAXH + 1], dig[MAXH];
      memcpy(pr[0], base_r, sizeof(double) * NK); memcpy(pi[0], base_i, sizeof(double) * NK); n3p[0] = n3o;
      const int cin = ccls(1 + H, s);
      int lev = 0; dig[0] = -1;
      while (lev >= 0) {
        if (++dig[lev] >= nopt[cin]) { lev--; continue; }
        int col = 1 + H + lev, n3 = n3p[lev] + on3[cin][dig[lev]], rem = H - 1 - lev;
        if (n3 > hi || n3 + 3 * rem < lo) continue;
        if (lev < H - 1) {
          /* a column moves D(k) by at most 6 (its 3-point DFT has norm 0, 12 or 36), so the rem columns
           * still to come cannot bring a partial sum back inside the bound from beyond sqrt(lim) + 6 rem */
          const double bnd = (sqrt(lim) + 6.0 * rem) * (sqrt(lim) + 6.0 * rem);
          int out = 0;
          for (int f = 0; f < NK; f++) { double a = pr[lev][f] + cr[col][dig[lev]][f], b = pi[lev][f] + ci[col][dig[lev]][f]; pr[lev + 1][f] = a; pi[lev + 1][f] = b; if (a * a + b * b > bnd) { out = 1; break; } }
          if (out) continue;
          n3p[lev + 1] = n3; lev++; dig[lev] = -1; continue;
        }
        states++;
        int ok = 1;
        for (int f = 0; f < NK; f++) { double a = pr[lev][f] + cr[col][dig[lev]][f], b = pi[lev][f] + ci[col][dig[lev]][f]; if (a * a + b * b > lim) { ok = 0; break; } }
        if (!ok) continue;
        for (int i = 0; i < H; i++) d[1 + H + i] = dig[i];
        if (nst) {   /* the whole vector must be least under the outer's stabilizer */
          int least = 1;
          for (int k = 0; k < nst && least; k++) { image(d, s, stab[k][0], stab[k][1], img); for (int i = 1 + H; i <= 2 * H; i++) { if (img[i] < d[i]) { least = 0; break; } if (img[i] > d[i]) break; } }
          if (!least) continue;
        }
        int X[MAXM], pv[MAXM]; row_of(d, s, X);
        psd_ok++;
        if (!pass3(X)) continue;
        paf(X, pv);
        if (s < 0) for (int t = 0; t <= NS; t++) pv[t] = T(t) - pv[t];
        uint32_t inner = 0; for (int i = H - 1; i >= 0; i--) inner = inner * 10 + dig[i];
        kept++; byn3[n3]++;
        if (count_only) continue;
        uint64_t key = canon_key(pv);
        if (KEYSET && !inkeys(key)) continue;
        buf[nb++] = (Rec){ key, (uint32_t)oi, inner };
        if (nb == 4096) {
#pragma omp critical
          fwrite(buf, sizeof(Rec), nb, out);
          nb = 0;
        }
      }
    }
#pragma omp critical
    fwrite(buf, sizeof(Rec), nb, out);
    free(buf);
  }
  fclose(out);
  fprintf(stderr, "p=%d %c n3 %d..%d outers [%llu,%llu): canonical outers %lld, leaves %lld, PSD pass %lld, kept %lld\n",
          P, s > 0 ? 'A' : 'B', lo, hi, (unsigned long long)from, (unsigned long long)to, outers, states, psd_ok, kept);
  printf("%lld %lld %lld %lld", outers, states, psd_ok, kept); for (int n = lo; n <= hi; n++) printf(" %lld", byn3[n]); printf("\n");
  return 0;
}

/* ---------------- join ---------------- */
static Rec *load(const char *path, long *n) {
  FILE *f = fopen(path, "rb"); if (!f) { perror(path); exit(1); }
  fseek(f, 0, SEEK_END); *n = ftell(f) / sizeof(Rec); fseek(f, 0, SEEK_SET);
  Rec *r = malloc(sizeof(Rec) * (*n + 1)); if (fread(r, sizeof(Rec), *n, f) != (size_t)*n) { perror("read"); exit(1); } fclose(f);
  qsort(r, *n, sizeof(Rec), cmprec); return r;
}
#include <dirent.h>
static int cmpu64(const void *a, const void *b) { uint64_t x = *(const uint64_t *)a, y = *(const uint64_t *)b; return x < y ? -1 : x > y; }
/* the keys of every record in a file or a directory of *.bin files, sorted and unique */
static void load_keys(const char *path, int (*want)(uint64_t)) {
  long cap = 1 << 20; KEYSET = malloc(cap * sizeof(uint64_t)); NKEYSET = 0;
  DIR *dir = opendir(path); struct dirent *e; char fn[4096];
  for (;;) {
    if (dir) { if (!(e = readdir(dir))) break; size_t n = strlen(e->d_name); if (n < 5 || strcmp(e->d_name + n - 4, ".bin")) continue; snprintf(fn, sizeof fn, "%s/%s", path, e->d_name); }
    else { if (NKEYSET < 0) break; snprintf(fn, sizeof fn, "%s", path); }
    FILE *f = fopen(fn, "rb"); if (!f) { perror(fn); exit(1); }
    Rec r[4096]; size_t got;
    while ((got = fread(r, sizeof(Rec), 4096, f)) > 0) for (size_t i = 0; i < got; i++) {
      if (want && !want(r[i].key)) continue;
      if (NKEYSET == cap) { cap *= 2; KEYSET = realloc(KEYSET, cap * sizeof(uint64_t)); if (!KEYSET) { fprintf(stderr, "out of memory\n"); exit(1); } }
      KEYSET[NKEYSET++] = r[i].key;
    }
    fclose(f);
    if (!dir) break;
  }
  if (dir) closedir(dir);
  qsort(KEYSET, NKEYSET, sizeof(uint64_t), cmpu64);
  long u = 0; for (long i = 0; i < NKEYSET; i++) if (!u || KEYSET[i] != KEYSET[u - 1]) KEYSET[u++] = KEYSET[i];
  NKEYSET = u;
}
static uint64_t *LOWKEYS; static long NLOWKEYS;
static int inlow(uint64_t k) { long a = 0, b = NLOWKEYS; while (a < b) { long m = (a + b) / 2; if (LOWKEYS[m] < k) a = m + 1; else b = m; } return a < NLOWKEYS && LOWKEYS[a] == k; }
/* records of a file, or of every *.bin in a directory, optionally only those whose key is in LOWKEYS */
static Rec *load_filtered(const char *path, long *n) {
  long cap = 1 << 16; Rec *out = malloc(cap * sizeof(Rec)); *n = 0;
  DIR *dir = opendir(path); struct dirent *e; char fn[4096]; int once = 0;
  for (;;) {
    if (dir) { if (!(e = readdir(dir))) break; size_t m = strlen(e->d_name); if (m < 5 || strcmp(e->d_name + m - 4, ".bin")) continue; snprintf(fn, sizeof fn, "%s/%s", path, e->d_name); }
    else { if (once++) break; snprintf(fn, sizeof fn, "%s", path); }
    FILE *f = fopen(fn, "rb"); if (!f) { perror(fn); exit(1); }
    Rec r[4096]; size_t got;
    while ((got = fread(r, sizeof(Rec), 4096, f)) > 0) for (size_t i = 0; i < got; i++) {
      if (LOWKEYS && !inlow(r[i].key)) continue;
      if (*n == cap) { cap *= 2; out = realloc(out, cap * sizeof(Rec)); }
      out[(*n)++] = r[i];
    }
    fclose(f);
  }
  if (dir) closedir(dir);
  qsort(out, *n, sizeof(Rec), cmprec);
  return out;
}
static const char ENC[4] = { 'a', 'b', 'c', 'd' };   /* -3 -1 1 3 */
static int run_join(const char *lowp, const char *highp, const char *outpath) {
  long nx, ny; Rec *rx = load(lowp, &nx);
  LOWKEYS = malloc(sizeof(uint64_t) * (nx + 1)); NLOWKEYS = 0;
  for (long i = 0; i < nx; i++) if (!NLOWKEYS || rx[i].key != LOWKEYS[NLOWKEYS - 1]) LOWKEYS[NLOWKEYS++] = rx[i].key;
  Rec *ry = load_filtered(highp, &ny);
  FILE *out = outpath ? fopen(outpath, "w") : stdout;
  long matches = 0, pairs = 0;
  for (long i = 0, j = 0; i < nx && j < ny;) {
    if (rx[i].key < ry[j].key) { i++; continue; } if (rx[i].key > ry[j].key) { j++; continue; }
    long i2 = i, j2 = j; while (i2 < nx && rx[i2].key == rx[i].key) i2++; while (j2 < ny && ry[j2].key == ry[j].key) j2++;
    for (long x = i; x < i2; x++) for (long y = j; y < j2; y++) {
      int dx[2 * MAXH + 1], dy[2 * MAXH + 1], X[MAXM], Y[MAXM], Yw[MAXM], px[MAXM], py[MAXM];
      digits_of(rx[x].outer, rx[x].inner, dx); digits_of(ry[y].outer, ry[y].inner, dy);
      row_of(dx, 1, X); row_of(dy, -1, Y); matches++;
      for (int u = 0; u < nunits; u++) {   /* every multiplier that aligns Y's PAF with X's complement */
        for (int t = 0; t < M; t++) Yw[t] = Y[(long)units[u] * t % M];
        int good = 1;
        for (int s = 0; s < M && good; s++) { int a = 0, b = 0; for (int t = 0; t < M; t++) { a += X[t] * X[(t + s) % M]; b += Yw[t] * Yw[(t + s) % M]; } px[0] = a; py[0] = b; if (a + b != T(s)) good = 0; }
        if (!good) continue;
        char sx[MAXM + 1], sy[MAXM + 1]; for (int t = 0; t < M; t++) { sx[t] = ENC[(X[t] + 3) / 2]; sy[t] = ENC[(Yw[t] + 3) / 2]; } sx[M] = sy[M] = 0;
        fprintf(out, "%s %s\n", sx, sy); pairs++;
      }
    }
    i = i2; j = j2;
  }
  if (outpath) fclose(out);
  fprintf(stderr, "p=%d join: low %ld, high %ld records, %ld key matches, %ld parent pairs (X, Y o w)\n", P, nx, ny, matches, pairs);
  free(rx); free(ry);
  return 0;
}

/* ---------------- classes ---------------- */
/* least image of a parent pair under the prescription group on parents: a common unit w mod M (rows swap
 * when chi(w) = -1), independent reversals and independent shifts by multiples of p */
static int dec(char c) { return 2 * (c - 'a') - 3; }
static void least_image(const int *X, const int *Y, char *out) {
  char best[2 * MAXM + 2] = { 0 }, cur[2 * MAXM + 2]; int have = 0;
  for (int w = 1; w < M; w++) {
    if (gcd(w, M) != 1) continue;
    int swap = chi[w % P] < 0;
    for (int r1 = 0; r1 < 2; r1++) for (int r2 = 0; r2 < 2; r2++) for (int c1 = 0; c1 < 3; c1++) for (int c2 = 0; c2 < 3; c2++) {
      for (int j = 0; j < M; j++) {
        int jx = (int)(((long)w * (r1 ? M - j : j) + (long)c1 * P) % M), jy = (int)(((long)w * (r2 ? M - j : j) + (long)c2 * P) % M);
        int x = X[jx], y = Y[jy];
        if (swap) { cur[j] = ENC[(y + 3) / 2]; cur[M + 1 + j] = ENC[(x + 3) / 2]; } else { cur[j] = ENC[(x + 3) / 2]; cur[M + 1 + j] = ENC[(y + 3) / 2]; }
      }
      cur[M] = ' '; cur[2 * M + 1] = 0;
      if (!have || strcmp(cur, best) < 0) { strcpy(best, cur); have = 1; }
    }
  }
  strcpy(out, best);
}
static int run_sym(const char *path) {
  FILE *f = fopen(path, "r"); if (!f) { perror(path); return 1; }
  char sx[256], sy[256], key[2 * MAXM + 2];
  while (fscanf(f, "%255s %255s", sx, sy) == 2) {
    int X[MAXM], Y[MAXM]; for (int t = 0; t < M; t++) { X[t] = dec(sx[t]); Y[t] = dec(sy[t]); }
    least_image(X, Y, key); printf("%s\n", key);
  }
  fclose(f); return 0;
}

/* plan: per block of raw outer indices, the canonical outers and their nominal inner states (n3 window) */
static int run_plan(int s, int lo, int hi, long block) {
  long double inner[3 * MAXP + 1] = { 1 }, nx[3 * MAXP + 1]; int cin = ccls(1 + H, s);
  for (int i = 0; i < H; i++) { memset(nx, 0, sizeof nx); for (int n = 0; n <= 3 * H; n++) if (inner[n] > 0) for (int o = 0; o < nopt[cin]; o++) nx[n + on3[cin][o]] += inner[n]; memcpy(inner, nx, sizeof nx); }
  uint64_t total = 12; for (int i = 0; i < H; i++) total *= 10;
  long nblocks = (long)((total + block - 1) / block);
  long *cnt = calloc(nblocks, sizeof(long)); double *wt = calloc(nblocks, sizeof(double));
#pragma omp parallel for schedule(dynamic, 1)
  for (long b = 0; b < nblocks; b++) {
    for (uint64_t oi = (uint64_t)b * block; oi < (uint64_t)(b + 1) * block && oi < total; oi++) {
      int d[2 * MAXH + 1], img[2 * MAXH + 1]; digits_of((uint32_t)oi, 0, d);
      int n3o = on3[0][d[0]]; for (int i = 1; i <= H; i++) n3o += on3[ccls(i, s)][d[i]];
      if (n3o > hi || n3o + 3 * H < lo) continue;
      int skip = 0;
      for (int e = 0; e < H && !skip; e++) for (int q = 0; q < 6 && !skip; q++) {
        if (!e && !q) continue;
        image(d, s, e, q, img);
        int cmp = 0; for (int i = 0; i <= H && !cmp; i++) cmp = (img[i] > d[i]) - (img[i] < d[i]);
        if (cmp < 0) skip = 1;
      }
      if (skip) continue;
      double w = 0; for (int n = lo - n3o; n <= hi - n3o; n++) if (n >= 0 && n <= 3 * H) w += (double)inner[n];
      cnt[b]++; wt[b] += w;
    }
  }
  for (long b = 0; b < nblocks; b++) printf("%ld %ld %.6g\n", b, cnt[b], wt[b]);
  return 0;
}

static int run_info(void) {
  /* raw rows per n3 for one kind, and the split point */
  long double cnt[3 * MAXP + 1] = { 0 }, nx[3 * MAXP + 1];
  for (int o = 0; o < 12; o++) cnt[on3[0][o]] += 1;
  for (int i = 1; i <= 2 * H; i++) { memset(nx, 0, sizeof nx); for (int n = 0; n <= 3 * P; n++) if (cnt[n] > 0) for (int o = 0; o < 10; o++) nx[n + on3[1][o]] += cnt[n]; memcpy(cnt, nx, sizeof cnt); }
  int sum = (3 * P - 1) / 2; long double low = 0, high = 0;
  for (int n = 0; n <= 3 * P; n++) { if (n <= sum / 2) low += cnt[n]; else if (n <= sum) high += cnt[n]; }
  printf("p=%d M=%d: n3(X)+n3(Y)=%d; low side n3<=%d: %.3Le rows, high side %d..%d: %.3Le rows; |H| = %d; canonical ~ %.3Le + %.3Le\n",
         P, M, sum, sum / 2, low, sum / 2 + 1, sum, high, 6 * H, low / (6 * H), high / (6 * H));
  return 0;
}

int main(int argc, char **argv) {
  if (argc < 3) { fprintf(stderr, "usage: see the header of lp9c.c\n"); return 2; }
  setup(atoi(argv[2])); setup_att3();
  if (!strcmp(argv[1], "enum") && argc >= 9) {
    int s = argv[3][0] == 'A' ? 1 : -1;
    return run_enum(s, atoi(argv[4]), atoi(argv[5]), strtoull(argv[6], 0, 10), strtoull(argv[7], 0, 10), argv[8]);
  }
  if (!strcmp(argv[1], "lowjoin") && argc >= 10) {   /* lowjoin P A n3lo n3hi from to highdir out: low records whose key is on the high side */
    load_keys(argv[8], NULL);
    fprintf(stderr, "%ld distinct high-side keys loaded from %s\n", NKEYSET, argv[8]);
    return run_enum(argv[3][0] == 'A' ? 1 : -1, atoi(argv[4]), atoi(argv[5]), strtoull(argv[6], 0, 10), strtoull(argv[7], 0, 10), argv[9]);
  }
  if (!strcmp(argv[1], "join") && argc >= 5) return run_join(argv[3], argv[4], argc > 5 ? argv[5] : NULL);
  if (!strcmp(argv[1], "sym") && argc >= 4) return run_sym(argv[3]);
  if (!strcmp(argv[1], "info")) return run_info();
  if (!strcmp(argv[1], "plan") && argc >= 7) return run_plan(argv[3][0] == 'A' ? 1 : -1, atoi(argv[4]), atoi(argv[5]), atol(argv[6]));
  fprintf(stderr, "bad arguments\n"); return 2;
}
