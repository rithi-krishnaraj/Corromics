// ===========================================================================
// src/vendor/sparcc3 — SparCC.py and the helpers it uses from core_methods.py
// and compositional_methods.py
//
// @author: jonathanfriedman
// Module for estimating the correlations in the basis when only compositional
// data is available.
//
// Matrices are arrays of rows (Float64Array), so C[i][j] reads like numpy's C[i, j].
// Rows of `counts` / `f` are samples, columns are components (features).
// ===========================================================================

const sparcc_matrix = (n, m) => Array.from({ length: n }, () => new Float64Array(m));

// ---------------------------------------------------------------------------
// core_methods.py
// ---------------------------------------------------------------------------

/**
 * Covert counts to fraction using given method.
 *
 * method : 'dirichlet' (default) | 'normalize' | 'pseudo'
 *     dirichlet - randomly draw from the corresponding posterior
 *                 Dirichlet distribution with a uniform prior.
 *                 That is, for a vector of counts C,
 *                 draw the fractions from Dirichlet(C+1).
 *     normalize - simply divide each row by its sum.
 *     pseudo    - add given pseudo count (defualt 1) to each count and
 *                 do simple normalization.
 * Each row (sample) is normalized.
 */
function to_fractions(frame, method = "dirichlet", p_counts = 1) {
  const normalize = (rows) => rows.map((r) => {
    const s = r.reduce((a, b) => a + b, 0);
    return Float64Array.from(r, (v) => v / s);
  });
  if (method === "normalize") return normalize(frame);
  if (method === "pseudo") return normalize(frame.map((r) => r.map((v) => v + p_counts)));
  if (method === "dirichlet") return frame.map((r) => np_random.dirichlet(Array.from(r, (v) => v + p_counts)));
  throw new Error(`Unsupported method "${method}"`);
}

// ---------------------------------------------------------------------------
// compositional_methods.py
// ---------------------------------------------------------------------------

/**
 * Do the central log-ratio (clr) transformation of frame.
 * Each row (sample) is transformed: log(x) - mean(log(x)).
 */
function clr(frame) {
  return frame.map((row) => {
    const temp = Float64Array.from(row, Math.log);
    const mean = temp.reduce((a, b) => a + b, 0) / temp.length;
    return temp.map((v) => v - mean);
  });
}

/** Sample variance (ddof=1) of a vector. */
function var_ddof1(y) {
  const n = y.length;
  let mean = 0;
  for (let k = 0; k < n; k++) mean += y[k];
  mean /= n;
  let ss = 0;
  for (let k = 0; k < n; k++) ss += (y[k] - mean) * (y[k] - mean);
  return ss / (n - 1);
}

/**
 * Return the variation matrix of frame.
 * Element i,j is the variance of the log ratio of components i and j.
 */
function variation_mat(frame) {
  const n = frame.length, m = frame[0].length;
  if (m > 1000) return variation_mat_slow(frame);
  // The fast numpy version computes log(x_i / x_j) for every (i, j), both triangles.
  const V = sparcc_matrix(m, m);
  const l = new Float64Array(n);
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < m; j++) {
      for (let k = 0; k < n; k++) l[k] = Math.log((1.0 * frame[k][i]) / frame[k][j]);
      V[i][j] = var_ddof1(l);
    }
  }
  return V;
}

/**
 * Return the variation matrix of frame.
 * Element i,j is the variance of the log ratio of components i and j.
 * Slower version to be used in case the fast version runs out of memeory.
 */
function variation_mat_slow(frame) {
  const n = frame.length, k = frame[0].length;
  const V = sparcc_matrix(k, k);
  const y = new Float64Array(n);
  for (let i = 0; i < k - 1; i++) {
    for (let j = i + 1; j < k; j++) {
      for (let s = 0; s < n; s++) y[s] = Math.log(frame[s][i] / frame[s][j]);
      // set ddof to divide by (n-1), rather than n, thus getting an unbiased estimator (rather than the ML one).
      const v = var_ddof1(y);
      V[i][j] = v;
      V[j][i] = v;
    }
  }
  return V;
}

// ---------------------------------------------------------------------------
// SparCC.py
// ---------------------------------------------------------------------------

/** np.linalg.solve(M, b) by LU decomposition with partial pivoting. */
function solve_linear(M, b) {
  const n = b.length;
  const A = M.map((row) => Float64Array.from(row));
  const x = Float64Array.from(b);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (A[p][c] === 0) throw new Error("Singular matrix");
    if (p !== c) {
      [A[p], A[c]] = [A[c], A[p]];
      [x[p], x[c]] = [x[c], x[p]];
    }
    const pivot_row = A[c];
    for (let r = c + 1; r < n; r++) {
      const row = A[r];
      const factor = row[c] / pivot_row[c];
      if (factor === 0) continue;
      for (let k = c; k < n; k++) row[k] -= factor * pivot_row[k];
      x[r] -= factor * x[c];
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let s = x[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / A[r][r];
  }
  return x;
}

/**
 * Find component pair with highest correlation among pairs that
 * weren't previously excluded.
 * Return the i,j of pair if it's correlaiton >= than th.
 * Otherwise return None.
 */
function new_excluded_pair(C, th = 0.1, previously_excluded = []) {
  const D = C.length;
  // work only on upper triangle, excluding diagonal
  const C_temp = sparcc_matrix(D, D);
  for (let i = 0; i < D; i++) for (let j = i + 1; j < D; j++) C_temp[i][j] = Math.abs(C[i][j]);

  // C_temp[tuple(zip(*previously_excluded))] = 0
  // In Python 3, with no previously excluded pairs this index is `()`, and
  // C_temp[()] = 0 sets the WHOLE matrix to 0, so no pair is ever excluded.
  // Kept as is, so the results match the Corromics app.
  if (previously_excluded.length === 0) {
    for (const row of C_temp) row.fill(0);
  } else {
    for (const [i, j] of previously_excluded) C_temp[i][j] = 0;
  }

  // argmax (the first NaN wins, as in numpy)
  let bi = 0, bj = 0, cmax = C_temp[0][0];
  search:
  for (let i = 0; i < D; i++) {
    for (let j = 0; j < D; j++) {
      const v = C_temp[i][j];
      if (Number.isNaN(v)) { bi = i; bj = j; cmax = v; break search; }
      if (v > cmax) { bi = i; bj = j; cmax = v; }
    }
  }
  if (cmax > th) return [bi, bj];
  return null;
}

/**
 * Estimate the variances of the basis of the compositional data x.
 * Assumes that the correlations are sparse (mean correlation is small).
 * The element of V_mat are refered to as t_ij in the SparCC paper.
 */
function basis_var(f, Var_mat, M, { V_min = 1e-10 } = {}) {
  // compute basis variances: V_base = inv(M) . V_vec
  // (M = ones + (D-2) * identity has eigenvalues D-2 and 2D-2, so it is never
  //  singular for D >= 4 and numpy's pinv fallback is not needed.)
  const V_vec = Var_mat.map((row) => row.reduce((a, b) => a + b, 0)); // elements are t_i's of SparCC paper
  const V_base = solve_linear(M, V_vec); // basis variances.
  // if any variances are <0 set them to V_min
  for (let i = 0; i < V_base.length; i++) if (V_base[i] <= 0) V_base[i] = V_min;
  return V_base;
}

/**
 * Given the estimated basis variances and observed fractions variation matrix,
 * compute the basis correlation & covaraince matrices.
 */
function C_from_V(Var_mat, V_base) {
  const D = V_base.length;
  const C_base = sparcc_matrix(D, D), Cov_base = sparcc_matrix(D, D);
  for (let i = 0; i < D; i++) {
    for (let j = 0; j < D; j++) {
      // Vi, Vj = np.meshgrid(V_base, V_base) -> Vi[i, j] = V_base[j], Vj[i, j] = V_base[i]
      const Vi = V_base[j], Vj = V_base[i];
      Cov_base[i][j] = 0.5 * (Vi + Vj - Var_mat[i][j]);
      C_base[i][j] = Cov_base[i][j] / Math.sqrt(Vi) / Math.sqrt(Vj);
    }
  }
  return [C_base, Cov_base];
}

/**
 * Estimate the correlations of the basis of the compositional data f.
 * Assumes that the correlations are sparse (mean correlation is small).
 */
function run_sparcc(f, { th = 0.1, xiter = 10 } = {}) {
  // observed log-ratio variances
  const Var_mat = variation_mat(f);
  const Var_mat_temp = Var_mat.map((row) => Float64Array.from(row));
  // Make matrix from eqs. 13 of SparCC paper such that: t_i = M * Basis_Varainces
  const D = Var_mat.length; // number of components
  const M = sparcc_matrix(D, D);
  for (let i = 0; i < D; i++) for (let j = 0; j < D; j++) M[i][j] = 1 + (i === j ? D - 2 : 0);
  // get approx. basis variances and from them basis covariances/correlations
  let V_base = basis_var(f, Var_mat_temp, M);
  let [C_base, Cov_base] = C_from_V(Var_mat, V_base);
  // Refine by excluding strongly correlated pairs
  const excluded_pairs = [];
  let excluded_comp = [];
  for (let xi = 0; xi < xiter; xi++) {
    // search for new pair to exclude
    const to_exclude = new_excluded_pair(C_base, th, excluded_pairs); // i,j pair, or None
    if (to_exclude === null) break; // terminate if no new pairs to exclude
    // exclude pair
    excluded_pairs.push(to_exclude);
    const [i, j] = to_exclude;
    M[i][j] -= 1;
    M[j][i] -= 1;
    M[i][i] -= 1;
    M[j][j] -= 1;
    for (const [a, b] of excluded_pairs) {
      Var_mat_temp[a][b] = 0;
      Var_mat_temp[b][a] = 0;
    }
    // search for new components to exclude
    const nexcluded = new Array(D).fill(0); // number of excluded pairs for each component
    for (const [a, b] of excluded_pairs) { nexcluded[a]++; nexcluded[b]++; }
    const excluded_comp_prev = new Set(excluded_comp);
    excluded_comp = nexcluded.map((n, c) => (n >= D - 3 ? c : -1)).filter((c) => c >= 0);
    const excluded_comp_new = excluded_comp.filter((c) => !excluded_comp_prev.has(c));
    if (excluded_comp_new.length > 0) {
      // check if enough components left
      if (excluded_comp.length > D - 4) {
        console.warn("Too many component excluded. Returning clr result.");
        return run_clr(f);
      }
      for (const xcomp of excluded_comp_new) {
        Var_mat_temp[xcomp].fill(0);
        for (let r = 0; r < D; r++) Var_mat_temp[r][xcomp] = 0;
        M[xcomp].fill(0);
        for (let r = 0; r < D; r++) M[r][xcomp] = 0;
        M[xcomp][xcomp] = 1;
      }
    }
    // run another sparcc iteration
    V_base = basis_var(f, Var_mat_temp, M);
    [C_base, Cov_base] = C_from_V(Var_mat, V_base);
    // set excluded components infered values to nans
    for (const xcomp of excluded_comp) {
      V_base[xcomp] = NaN;
      C_base[xcomp].fill(NaN);
      Cov_base[xcomp].fill(NaN);
      for (let r = 0; r < D; r++) { C_base[r][xcomp] = NaN; Cov_base[r][xcomp] = NaN; }
    }
  }
  return [V_base, C_base, Cov_base];
}

/**
 * Estimate the correlations of the compositional data f.
 * Data is transformed using the central log ratio (clr) transform.
 */
function run_clr(f) {
  const z = clr(f);
  const n = z.length, D = z[0].length;
  // Cov_base = cov(z, rowvar=0); C_base = corrcoef(z, rowvar=0)
  const means = new Float64Array(D);
  for (const row of z) for (let j = 0; j < D; j++) means[j] += row[j];
  for (let j = 0; j < D; j++) means[j] /= n;
  const Cov_base = sparcc_matrix(D, D);
  const fact = 1 / (n - 1);
  for (let i = 0; i < D; i++) {
    for (let j = i; j < D; j++) {
      let s = 0;
      for (let k = 0; k < n; k++) s += (z[k][i] - means[i]) * (z[k][j] - means[j]);
      Cov_base[i][j] = Cov_base[j][i] = s * fact;
    }
  }
  const stddev = Float64Array.from({ length: D }, (_, i) => Math.sqrt(Cov_base[i][i]));
  const C_base = sparcc_matrix(D, D);
  for (let i = 0; i < D; i++) {
    for (let j = 0; j < D; j++) {
      const c = Cov_base[i][j] / stddev[i] / stddev[j];
      C_base[i][j] = Math.max(Math.min(c, 1), -1);
    }
  }
  const V_base = Float64Array.from({ length: D }, (_, i) => Cov_base[i][i]);
  return [V_base, C_base, Cov_base];
}

/**
 * Compute the basis correlations between all components of
 * the compositional data f.
 *
 * Parameters
 * ----------
 * f : 2D array of relative abundances. Columns are counts, rows are samples.
 * method : 'sparcc' (default) | 'clr'
 *
 * Returns [V_base, C_base, Cov_base]: estimated basis variances, correlation
 * matrix and covariance matrix.
 *
 * kwarg   Accepts   Default   Desctiption
 * th      0<th<1    0.1       exclusion threshold for SparCC.
 * xiter   int       10        number of exclusion iterations for SparCC.
 */
function basis_corr(f, method = "sparcc", kwargs = {}) {
  method = method.toLowerCase();
  const k = f[0].length;
  // compute basis variances & correlations
  if (k < 4) {
    throw new Error(`Can not detect correlations between compositions of <4 components (${k} given)`);
  }
  let V_base, C_base, Cov_base;
  if (method === "clr") {
    [V_base, C_base, Cov_base] = run_clr(f);
  } else if (method === "sparcc") {
    [V_base, C_base, Cov_base] = run_sparcc(f, kwargs);
    const tol = 1e-3; // tolerance for correlation range
    // np.max(np.abs(C_base)) is NaN if any value is NaN, and NaN > 1 + tol is False
    let max_abs = 0;
    for (const row of C_base) for (const v of row) max_abs = Math.max(max_abs, Math.abs(v));
    if (max_abs > 1 + tol) {
      console.warn("Sparcity assumption violated. Returning clr result.");
      [V_base, C_base, Cov_base] = run_clr(f);
    }
  } else {
    throw new Error(`Unsupported basis correlation method: "${method}"`);
  }
  return [V_base, C_base, Cov_base];
}

/** numpy.nanmedian over a list of equally long vectors (element by element). */
function nanmedian_of(arrays) {
  const out = new Float64Array(arrays[0].length);
  for (let i = 0; i < out.length; i++) {
    const vals = arrays.map((a) => a[i]).filter((v) => !Number.isNaN(v)).sort((a, b) => a - b);
    const n = vals.length;
    out[i] = n === 0 ? NaN : n % 2 ? vals[(n - 1) / 2] : (vals[n / 2 - 1] + vals[n / 2]) / 2;
  }
  return out;
}

/**
 * Compute correlations between all components of counts matrix.
 * Run several iterations, in each the fractions are re-estimated,
 * and return the median of all iterations.
 * Running several iterations is only helpful with 'dirichlet'
 * normalization method, as with other methods all iterations
 * will give identical results. Thus, if using other normalizations
 * set 'iter' parameter to 1.
 *
 * Parameters
 * ----------
 * counts : 2D array of counts. Columns are components, rows are samples.
 * method : 'SparCC' (default) | 'clr'
 *     (the pearson / spearman / kendall options of the original are not used by Corromics)
 *
 * Returns [cor_med, cov_med]: estimated correlation values and covariance matrix.
 *
 * kwarg   Accepts   Default    Desctiption
 * iter    int       20         number of estimation iteration to average over.
 * oprint  bool      True       print iteration progress?
 * th      0<th<1    0.1        exclusion threshold for SparCC.
 * xiter   int       10         number of exclusion iterations for sparcc.
 * norm    str       dirichlet  method used to normalize the counts to fractions.
 */
function sparcc_main(counts, method = "SparCC", kwargs = {}) {
  method = method.toLowerCase();
  const { oprint = true, iter: n_iter = 20, norm = "dirichlet", th = 0.1, xiter = 10 } = kwargs;
  if (method !== "sparcc" && method !== "clr") throw new Error(`Unsupported method "${method}"`);

  const cor_list = []; // list of cor matrices from different random fractions
  const var_list = []; // list of cov matrices from different random fractions
  for (let i = 0; i < n_iter; i++) {
    if (oprint) console.log("\tRunning iteration" + String(i));
    const fracs = to_fractions(counts, norm);
    const [, cor_sparse, cov_sparse] = basis_corr(fracs, method, { th, xiter });
    var_list.push(Float64Array.from(cov_sparse, (row, d) => row[d]));
    cor_list.push(cor_sparse);
  }
  const D = cor_list[0].length;
  const var_med = nanmedian_of(var_list); // median variances
  const cor_med = cor_list[0].map((_, r) => nanmedian_of(cor_list.map((c) => c[r]))); // median correlations
  const cov_med = cor_med.map((row, r) => row.map((v, c) => v * var_med[c] ** 0.5 * var_med[r] ** 0.5));
  return [cor_med, cov_med];
}
