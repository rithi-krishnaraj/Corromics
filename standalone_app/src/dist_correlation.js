// ===========================================================================
// src/dist_correlation.py
// ===========================================================================

function distance_correlation_1d(x, y) {
  if (x.length !== y.length) throw new Error("x and y must have the same length.");

  const n = x.length;
  if (n < 3) return NaN;

  // The n x n matrices are stored row by row in one array (as numpy does),
  // and the sums are done in numpy's order, so the results match to the last digit.
  const mean = (values) => np_sum(values) / values.length;

  // a = |x_i - x_j|, b = |y_i - y_j|, double-centred:
  // A = a - a.mean(axis=0)[None, :] - a.mean(axis=1)[:, None] + a.mean()
  const centred = (v) => {
    const d = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) d[i * n + j] = Math.abs(v[i] - v[j]);
    }
    const col_mean = new Float64Array(n); // a.mean(axis=0): adds the rows one after another
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) col_mean[j] += d[i * n + j];
    }
    for (let j = 0; j < n; j++) col_mean[j] /= n;
    const row_mean = new Float64Array(n); // a.mean(axis=1)
    for (let i = 0; i < n; i++) row_mean[i] = np_sum(d, i * n, n) / n;
    const grand_mean = mean(d); // a.mean()

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) d[i * n + j] = d[i * n + j] - col_mean[j] - row_mean[i] + grand_mean;
    }
    return d;
  };
  const A = centred(x);
  const B = centred(y);

  const product = (P, Q) => P.map((p, k) => p * Q[k]);
  const dcov2 = mean(product(A, B));
  const dvarx = mean(product(A, A));
  const dvary = mean(product(B, B));

  if (dvarx <= 0 || dvary <= 0) return 0.0;

  return Math.sqrt(dcov2) / Math.sqrt(Math.sqrt(dvarx * dvary));
}

/** np.nanstd(x) == 0 (NaN is skipped; all-NaN gives NaN, which is not 0). */
function nanstd_is_zero(x) {
  const vals = Float64Array.from(Array.from(x).filter((v) => !Number.isNaN(v)));
  if (!vals.length) return false;
  const mean = np_mean(vals);
  return vals.every((v) => v - mean === 0);
}

/**
 * Worker job: distance correlation of every metabolite with every omics feature.
 * met / omics hold one row of samples per feature (row-major).
 * Returns the pairs that got a score: metabolite row, omics row and the score.
 */
JOBS.distance_correlation = function ({ met, omics, n_samples, n_met, n_omics }, progress) {
  const row = (block, i) => block.subarray(i * n_samples, (i + 1) * n_samples);
  const all_not_finite = (v) => v.every((t) => !Number.isFinite(t));

  const total_pairs = n_met * n_omics;
  let completed_pairs = 0;
  const start_time = Date.now() / 1000;
  const met_rows = [], omics_rows = [], scores = [];

  for (let m = 0; m < n_met; m++) {
    const x = row(met, m);

    if (all_not_finite(x) || nanstd_is_zero(x)) {
      completed_pairs += n_omics;
      progress(completed_pairs, total_pairs, start_time);
      continue;
    }

    for (let o = 0; o < n_omics; o++) {
      const y = row(omics, o);

      if (!(all_not_finite(y) || nanstd_is_zero(y))) {
        const xs = [], ys = [];
        for (let k = 0; k < n_samples; k++) {
          if (Number.isFinite(x[k]) && Number.isFinite(y[k])) { xs.push(x[k]); ys.push(y[k]); }
        }
        if (xs.length >= 3) {
          met_rows.push(m);
          omics_rows.push(o);
          scores.push(distance_correlation_1d(xs, ys));
        }
      }

      completed_pairs += 1;
      if (completed_pairs % 100 === 0 || completed_pairs === total_pairs) {
        progress(completed_pairs, total_pairs, start_time);
      }
    }
  }
  return { met_rows, omics_rows, scores };
};

async function compute_distance_correlation({ metabolome_ft, omics_ft, progress_callback = null }) {
  const omics_columns = new Set(omics_ft.columns);
  const common_samples = py_sorted(metabolome_ft.columns.filter((c) => omics_columns.has(c)));

  if (common_samples.length < 3) {
    throw new Error("At least 3 shared samples are required for distance correlation.");
  }

  const metabolome_sub = metabolome_ft.select(common_samples);
  const omics_sub = omics_ft.select(common_samples);

  const out = await run_job("distance_correlation", {
    met: rows_block(metabolome_sub, 0, metabolome_sub.shape[0]),
    omics: rows_block(omics_sub, 0, omics_sub.shape[0]),
    n_samples: common_samples.length,
    n_met: metabolome_sub.shape[0],
    n_omics: omics_sub.shape[0],
  }, progress_callback);

  // results.append({...}) for every scored pair -> pd.DataFrame(results)
  const n = out.scores.length;
  if (n === 0) return [new DataFrame(), common_samples];
  const results_df = new DataFrame({
    index: Array.from({ length: n }, (_, i) => String(i)),
    columns: ["Feature", "Variable", "Estimate", "P-value", "BH-Corrected P-Value", "Method", "R2"],
    data: {
      "Feature": out.met_rows.map((m) => metabolome_sub.index[m]),
      "Variable": out.omics_rows.map((o) => omics_sub.index[o]),
      "Estimate": out.scores,
      "P-value": new Array(n).fill(NaN),
      "BH-Corrected P-Value": new Array(n).fill(NaN),
      "Method": new Array(n).fill("distance_correlation"),
      "R2": new Array(n).fill(NaN),
    },
    dtypes: {
      "Feature": "object", "Variable": "object", "Estimate": "float", "P-value": "float",
      "BH-Corrected P-Value": "float", "Method": "object", "R2": "float",
    },
  });
  return [results_df, common_samples];
}

async function run_distance_correlation({ metabolome_ft, omics_ft, progress_callback = null }) {
  const [results_df, common_samples] = await compute_distance_correlation({
    metabolome_ft,
    omics_ft,
    progress_callback,
  });
  return [results_df, common_samples];
}
