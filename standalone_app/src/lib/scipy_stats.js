// ===========================================================================
// The few scipy / statsmodels functions Corromics calls
//
//   scipy.stats.pearsonr, scipy.stats.spearmanr, scipy.stats.rankdata
//   statsmodels.stats.multitest.multipletests(method="fdr_bh")
//
// They follow the library code step by step (scipy 1.15, statsmodels 0.14),
// so estimates agree to ~1e-15 and p-values to ~1e-13.
// ===========================================================================

// ---------------------------------------------------------------------------
// numpy's summation order
// ---------------------------------------------------------------------------

/**
 * np.sum of a float64 vector: numpy adds in blocks with 8 partial sums
 * (pairwise summation), so its result can differ from a plain loop in the
 * last bit. Matching it matters where Corromics tests a value for exactly 0
 * (np.nanstd(x) == 0).
 */
function np_sum(a, start = 0, n = a.length - start) {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res += a[start + i];
    return res;
  }
  if (n <= 128) {
    const r = [];
    for (let j = 0; j < 8; j++) r.push(a[start + j]);
    let i = 8;
    for (; i < n - (n % 8); i += 8) {
      for (let j = 0; j < 8; j++) r[j] += a[start + i + j];
    }
    let res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
    for (; i < n; i++) res += a[start + i];
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return np_sum(a, start, n2) + np_sum(a, start + n2, n - n2);
}

/** np.mean of a float64 vector. */
function np_mean(a) {
  return np_sum(a) / a.length;
}

// ---------------------------------------------------------------------------
// Special functions
// ---------------------------------------------------------------------------

const LANCZOS_G = 7;
const LANCZOS_COEF = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

/** log(Gamma(x)) for x > 0 (Lanczos approximation). */
function lgamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = LANCZOS_COEF[0];
  const t = x + LANCZOS_G + 0.5;
  for (let i = 1; i < LANCZOS_G + 2; i++) a += LANCZOS_COEF[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Continued fraction of the incomplete beta function (modified Lentz). */
function betacf(a, b, x) {
  const FPMIN = 1e-300, EPS = 1e-16, MAXIT = 10000;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** The prefactor x^a (1-x)^b / (a B(a, b)) without the 1/a. */
function beta_front(a, b, x) {
  return Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log1p(-x));
}

/** scipy.special.betainc(a, b, x): the regularized incomplete beta function I_x(a, b). */
function betainc(a, b, x) {
  if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(x)) return NaN;
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = beta_front(a, b, x);
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** scipy.special.betaincc(a, b, x) = 1 - I_x(a, b), computed without the cancellation. */
function betaincc(a, b, x) {
  if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(x)) return NaN;
  if (x <= 0) return 1;
  if (x >= 1) return 0;
  const bt = beta_front(a, b, x);
  if (x < (a + 1) / (a + b + 2)) return 1 - (bt * betacf(a, b, x)) / a;
  return (bt * betacf(b, a, 1 - x)) / b;
}

/** scipy.special.stdtr(df, t): CDF of Student's t distribution. */
function stdtr(df, t) {
  if (!(df > 0) || Number.isNaN(t)) return NaN;
  if (t === 0) return 0.5;
  if (t === -Infinity) return 0;
  if (t === Infinity) return 1;
  const tail = 0.5 * betainc(df / 2, 0.5, df / (df + t * t));
  return t < 0 ? tail : 1 - tail;
}

// ---------------------------------------------------------------------------
// scipy.stats.pearsonr
// ---------------------------------------------------------------------------

/**
 * The part of pearsonr that depends on one input only:
 * xm = x - mean(x), scaled to unit length (xm / norm(xm)).
 */
function pearson_prepare(x) {
  const n = x.length;
  let constant = true;
  for (let i = 1; i < n; i++) if (!(x[i] === x[0])) { constant = false; break; }
  if (n > 0 && Number.isNaN(x[0])) constant = false; // NaN == NaN is False in numpy

  const mean = np_mean(x);

  const xm = new Float64Array(n);
  let xmax = 0;
  for (let i = 0; i < n; i++) {
    xm[i] = x[i] - mean;
    xmax = Math.max(xmax, Math.abs(xm[i])); // NaN stays NaN, as in np.max
  }
  // normxm = xmax * norm(xm / xmax), which avoids overflow
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const v = xm[i] / xmax;
    ss += v * v;
  }
  const normxm = xmax * Math.sqrt(ss);
  for (let i = 0; i < n; i++) xm[i] = xm[i] / normxm;
  return { unit: xm, constant };
}

/** pearsonr(x, y) -> [r, p] for inputs already passed through pearson_prepare. */
function pearsonr_prepared(px, py, n) {
  if (n < 2) throw new Error("`x` and `y` must have length at least 2.");
  // If an input is constant, the correlation coefficient is not defined.
  if (px.constant || py.constant) return [NaN, NaN];

  let r = 0;
  for (let i = 0; i < n; i++) r += px.unit[i] * py.unit[i];
  // Presumably, if abs(r) > 1, then it is only some small artifact of floating point arithmetic.
  r = Math.max(Math.min(r, 1.0), -1.0);

  if (n === 2) {
    r = Math.round(r);
    return [r, Number.isNaN(r) ? NaN : 1.0];
  }
  // Under H0, r follows a beta distribution on (-1, 1) with a = b = n/2 - 1.
  const ab = n / 2 - 1;
  const p = 2 * betaincc(ab, ab, (Math.abs(r) + 1) / 2);
  return [r, p];
}

/** scipy.stats.pearsonr(x, y) -> [statistic, pvalue] (two-sided). */
function pearsonr(x, y) {
  return pearsonr_prepared(pearson_prepare(x), pearson_prepare(y), x.length);
}

// ---------------------------------------------------------------------------
// scipy.stats.rankdata / scipy.stats.spearmanr
// ---------------------------------------------------------------------------

/** scipy.stats.rankdata(a, method="average"). */
function rankdata(a) {
  const n = a.length;
  const order = Array.from({ length: n }, (_, i) => i)
    .sort((i, j) => (a[i] < a[j] ? -1 : a[i] > a[j] ? 1 : i - j));
  const ranks = new Float64Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && a[order[j + 1]] === a[order[i]]) j++;
    const avg = (i + j) / 2 + 1; // ranks are 1-based
    for (let k = i; k <= j; k++) ranks[order[k]] = avg;
    i = j + 1;
  }
  return ranks;
}

/**
 * The part of spearmanr that depends on one input only: its ranks minus their
 * mean, and the variance term of np.corrcoef.
 */
function spearman_prepare(x) {
  const n = x.length;
  let constant = true;
  for (let i = 1; i < n; i++) if (!(x[i] === x[0])) { constant = false; break; }
  if (n > 0 && Number.isNaN(x[0])) constant = false;
  const has_nan = x.some((v) => Number.isNaN(v));
  if (constant || has_nan) return { constant, has_nan };

  const ranks = rankdata(x);
  const mean = np_mean(ranks);
  let ss = 0;
  for (let i = 0; i < n; i++) {
    ranks[i] -= mean;
    ss += ranks[i] * ranks[i];
  }
  return { constant, has_nan, centered: ranks, ss };
}

/** spearmanr(x, y) -> [rho, p] for inputs already passed through spearman_prepare. */
function spearmanr_prepared(px, py, n) {
  if (n <= 1) return [NaN, NaN];
  // If an input is constant, the correlation coefficient is not defined.
  if (px.constant || py.constant) return [NaN, NaN];
  // nan_policy="propagate"
  if (px.has_nan || py.has_nan) return [NaN, NaN];

  // np.corrcoef of the two rank vectors: cov * (1 / (n - 1)), then divide by the std devs
  const fact = 1 / (n - 1);
  let sxy = 0;
  for (let i = 0; i < n; i++) sxy += px.centered[i] * py.centered[i];
  let rs = (sxy * fact) / Math.sqrt(py.ss * fact) / Math.sqrt(px.ss * fact);
  rs = Math.max(Math.min(rs, 1.0), -1.0);

  const dof = n - 2; // degrees of freedom
  const t = rs * Math.sqrt(Math.max(dof / ((rs + 1.0) * (1.0 - rs)), 0));
  const p = 2 * stdtr(dof, -Math.abs(t));
  return [rs, p];
}

/** scipy.stats.spearmanr(x, y) -> [statistic, pvalue] (two-sided). */
function spearmanr(x, y) {
  return spearmanr_prepared(spearman_prepare(x), spearman_prepare(y), x.length);
}

// ---------------------------------------------------------------------------
// statsmodels.stats.multitest.multipletests(pvals, method="fdr_bh")
// ---------------------------------------------------------------------------

/** np.argsort with NaN sorted to the end. */
function argsort_nan_last(values) {
  return Array.from({ length: values.length }, (_, i) => i).sort((i, j) => {
    const a = values[i], b = values[j];
    if (Number.isNaN(a)) return Number.isNaN(b) ? i - j : 1;
    if (Number.isNaN(b)) return -1;
    return a - b || i - j;
  });
}

/**
 * Benjamini-Hochberg corrected p-values, as fdrcorrection(method="indep").
 * Like statsmodels, a NaN p-value makes the corrected values NaN as well
 * (np.minimum.accumulate passes NaN on).
 */
function multipletests_fdr_bh(pvals) {
  const n = pvals.length;
  const sortind = argsort_nan_last(pvals);
  const raw = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const ecdffactor = (k + 1) / n;
    raw[k] = pvals[sortind[k]] / ecdffactor;
  }
  // np.minimum.accumulate(raw[::-1])[::-1]
  const corrected_sorted = new Float64Array(n);
  let acc = NaN;
  for (let k = n - 1; k >= 0; k--) {
    if (k === n - 1) acc = raw[k];
    else acc = Number.isNaN(acc) || Number.isNaN(raw[k]) ? NaN : Math.min(acc, raw[k]);
    corrected_sorted[k] = acc > 1 ? 1 : acc;
  }
  const corrected = new Float64Array(n);
  for (let k = 0; k < n; k++) corrected[sortind[k]] = corrected_sorted[k];
  return corrected;
}
