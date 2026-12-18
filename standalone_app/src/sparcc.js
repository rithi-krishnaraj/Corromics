// ===========================================================================
// src/sparcc.py
// ===========================================================================

const SPARCC_RESTRICTED_MAX_FEATURES = 1500;
const SPARCC_LOCAL_WARNING_FEATURES = 2500;
const SPARCC_BASE_OVERHEAD_FACTOR = 20;
const SPARCC_ITERATION_OVERHEAD_FACTOR = 5;

/**
 * The vendored SparCC3 runtime is bundled with the app (src/vendor/sparcc3.js),
 * so there is no script path to look up; kept for the same call signature.
 */
function get_sparcc_script_path() {
  return "src/vendor/sparcc3/SparCC.py";
}

/**
 * Available memory in GB. Browsers don't report free memory; Chrome and Edge
 * give an approximate device memory (navigator.deviceMemory, at most 8), and
 * 4 GB is assumed elsewhere.
 */
function available_memory_gb() {
  return (typeof navigator !== "undefined" && navigator.deviceMemory) || 4;
}

/**
 * Estimate SparCC matrix size and decide whether to warn or block the run.
 */
function assess_sparcc_run_size(metabolome_ft, omics_ft, is_restricted_mode, iter_num = 1) {
  const total_features = metabolome_ft.shape[0] + omics_ft.shape[0];
  const matrix_gb = (total_features ** 2 * 8) / 1024 ** 3;
  const available = available_memory_gb();
  const memory_pressure_gb = matrix_gb * (
    SPARCC_BASE_OVERHEAD_FACTOR + iter_num * SPARCC_ITERATION_OVERHEAD_FACTOR
  );
  const memory_pressure_ratio = available > 0 ? memory_pressure_gb / available : Infinity;

  let risk;
  if (
    (is_restricted_mode && total_features > SPARCC_RESTRICTED_MAX_FEATURES)
    || memory_pressure_ratio >= 0.70
    || (total_features > SPARCC_LOCAL_WARNING_FEATURES && iter_num >= 3)
  ) {
    risk = "High";
  } else if (
    memory_pressure_ratio >= 0.35
    || total_features > SPARCC_LOCAL_WARNING_FEATURES
    || iter_num >= 4
  ) {
    risk = "Medium";
  } else {
    risk = "Low";
  }

  return {
    total_features,
    matrix_gb,
    available_memory_gb: available,
    memory_pressure_gb,
    memory_pressure_ratio,
    risk,
    blocked: is_restricted_mode && total_features > SPARCC_RESTRICTED_MAX_FEATURES,
    warn: total_features > SPARCC_LOCAL_WARNING_FEATURES,
    restricted_limit: SPARCC_RESTRICTED_MAX_FEATURES,
    local_warning_limit: SPARCC_LOCAL_WARNING_FEATURES,
  };
}

/**
 * Worker job: SparCC on a samples x features count matrix (row-major).
 * The Dirichlet draws continue numpy's global random state, which is passed in and back.
 */
JOBS.sparcc = function ({ counts, n_samples, n_features, iter_num, rng_state }) {
  np_random.set_state(rng_state);
  const rows = Array.from({ length: n_samples }, (_, s) => counts.subarray(s * n_features, (s + 1) * n_features));
  const [corr_values] = sparcc_main(rows, "SparCC", { iter: iter_num, oprint: false });
  const corr = new Float64Array(n_features * n_features);
  corr_values.forEach((row, i) => corr.set(row, i * n_features));
  return { corr, rng_state: np_random.get_state() };
};

/**
 * Run SparCC3 and return the feature×feature correlation matrix.
 *
 * Parameters
 * ----------
 * X_features_by_samples : DataFrame
 *     Input table with rows = features and columns = samples.
 * sparcc3_script_path : str
 *     Path to SparCC.py
 *
 * Returns
 * -------
 * { labels, values }: SparCC correlation matrix (values[i * n + j]).
 */
async function compute_sparcc3_corr(
  X_features_by_samples,
  sparcc3_script_path,
  iter_num = 1,
  progress_callback = null,
  estimated_seconds = 60,
) {
  const block = rows_block(X_features_by_samples, 0, X_features_by_samples.shape[0]);

  if (block.some((v) => Number.isNaN(v))) throw new Error("Input contains NaNs.");
  if (block.some((v) => v < 0)) throw new Error("Input contains negative values.");

  const [n_features, n_samples] = X_features_by_samples.shape;
  const feature_labels = X_features_by_samples.index.map(String);

  // counts_samples_by_features = sparcc_input.T
  const counts = new Float64Array(n_samples * n_features);
  for (let f = 0; f < n_features; f++) {
    for (let s = 0; s < n_samples; s++) counts[s * n_features + f] = block[f * n_samples + s];
  }

  // While SparCC runs, update the progress bar from the elapsed time every 0.5 s.
  const start_time = Date.now() / 1000;
  const timer = progress_callback ? setInterval(() => progress_callback(start_time, estimated_seconds), 500) : null;
  try {
    const result = await run_job("sparcc", {
      counts, n_samples, n_features, iter_num, rng_state: np_random.get_state(),
    });
    np_random.set_state(result.rng_state);
    return { labels: feature_labels, values: result.corr };
  } finally {
    if (timer) clearInterval(timer);
  }
}

/**
 * Convert SparCC feature×feature corr matrix into CorrOmics output format:
 * {asv: DataFrame(index=metabolites, columns=[Estimate, P-value, BH..., R2])},
 * stored as one block like calculate_correlations_parallel's results.
 */
function sparcc_corr_to_results_dict(corr, metabolome_names, asv_names) {
  const position = new Map();
  corr.labels.forEach((label, i) => { if (!position.has(label)) position.set(label, i); });

  // Ensure all requested names exist in corr
  const missing_mets = metabolome_names.filter((m) => !position.has(m));
  const missing_asvs = asv_names.filter((a) => !position.has(a));
  if (missing_mets.length || missing_asvs.length) {
    throw new Error(
      "SparCC corr matrix missing features. " +
      `Missing metabolites: ${py_list(missing_mets.slice(0, 5))}${missing_mets.length > 5 ? "..." : ""}; ` +
      `Missing ASVs: ${py_list(missing_asvs.slice(0, 5))}${missing_asvs.length > 5 ? "..." : ""}`
    );
  }

  const n = corr.labels.length;
  const L = metabolome_names.length;
  const size = asv_names.length * L;
  const est = new Float64Array(size);
  asv_names.forEach((asv, i) => {
    const col = position.get(asv);
    metabolome_names.forEach((met, j) => { est[i * L + j] = corr.values[position.get(met) * n + col]; });
  });
  return {
    asv_names: asv_names.map(String),
    metabolome_names,
    "Estimate": est,
    "P-value": new Float64Array(size).fill(NaN),
    "BH-Corrected P-Value": new Float64Array(size).fill(NaN),
    "R2": new Float64Array(size).fill(NaN),
  };
}

async function run_sparcc_for_omics_pair({
  metabolome_ft,
  omics_ft,
  sparcc_script_path,
  iter_num = 1,
  progress_callback = null,
  estimated_seconds = 60,
}) {
  // (column names and index labels are already strings here)
  const omics_columns = new Set(omics_ft.columns);
  const common_samples = metabolome_ft.columns.filter((c) => omics_columns.has(c));
  if (common_samples.length < 3) {
    throw new Error(`Not enough shared samples for SparCC: ${common_samples.length}`);
  }

  const combined_for_sparcc = concat_rows(
    metabolome_ft.select(common_samples),
    omics_ft.select(common_samples),
  );

  const corr = await compute_sparcc3_corr(
    combined_for_sparcc,
    sparcc_script_path,
    iter_num,
    progress_callback,
    estimated_seconds,
  );

  const results = sparcc_corr_to_results_dict(
    corr,
    metabolome_ft.index.map(String),
    omics_ft.index.map(String),
  );

  return [corr, results, common_samples];
}
