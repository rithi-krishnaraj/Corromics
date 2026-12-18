// ===========================================================================
// src/correlation.py
//
// Not ported because no page uses them: merge_asv_correlation_results,
// centered_button, check_memory_limit, shuffle_samples, double_shuffle,
// dynamic_winsorize, filter_low_variance_features.
// ===========================================================================

function combine_dataframes(df1, df2) {
  // Align columns by names
  const df2_columns = new Set(df2.columns);
  const common_columns = df1.columns.filter((c) => df2_columns.has(c));

  // Subset DataFrames to common columns
  const df1_aligned = df1.select(common_columns);
  const df2_aligned = df2.select(common_columns);

  // Combine the DataFrames
  return concat_rows(df1_aligned, df2_aligned);
}

/**
 * Compute correlations for a single ASV column.
 *
 * `asv` and each entry of `metabolomics` are vectors already prepared with
 * pearson_prepare / spearman_prepare (the part of scipy's pearsonr /
 * spearmanr that depends on one input only), so it is done once per feature.
 * Returns the columns Estimate, P-value, BH-Corrected P-Value and R2.
 */
function calculate_single_asv(asv, metabolomics, n_samples, method = "pearson") {
  if (method !== "pearson" && method !== "spearman") {
    throw new Error("Method must be 'pearson' or 'spearman'.");
  }

  // Select the appropriate correlation function
  const corr_func = method === "pearson" ? pearsonr_prepared : spearmanr_prepared;

  // Compute correlations
  const correlations = metabolomics.map((met) => corr_func(asv, met, n_samples));

  // Extract correlation coefficients and p-values
  const correlation_coefficients = correlations.map((c) => c[0]);
  const p_values = correlations.map((c) => c[1]);

  // Calculate R^2 values
  const r_squared = correlation_coefficients.map((r) => r ** 2);

  // Apply FDR correction to p-values
  const fdr_corrected_p_values = multipletests_fdr_bh(p_values);

  return { correlation_coefficients, p_values, fdr_corrected_p_values, r_squared };
}

/**
 * Worker job: every ASV against every metabolite.
 * metabolomics / asvs hold one row of samples per feature (row-major).
 */
JOBS.correlations = function ({ method, metabolomics, asvs, n_samples, n_metabolites, n_asvs }, progress) {
  const prepare = method === "pearson" ? pearson_prepare : spearman_prepare;
  const row = (block, i) => block.subarray(i * n_samples, (i + 1) * n_samples);

  const prepared_metabolites = [];
  for (let j = 0; j < n_metabolites; j++) prepared_metabolites.push(prepare(row(metabolomics, j)));

  const size = n_asvs * n_metabolites;
  const out = {
    "Estimate": new Float64Array(size),
    "P-value": new Float64Array(size),
    "BH-Corrected P-Value": new Float64Array(size),
    "R2": new Float64Array(size),
  };
  const start_time = Date.now();
  for (let i = 0; i < n_asvs; i++) {
    const res = calculate_single_asv(prepare(row(asvs, i)), prepared_metabolites, n_samples, method);
    const at = i * n_metabolites;
    out["Estimate"].set(res.correlation_coefficients, at);
    out["P-value"].set(res.p_values, at);
    out["BH-Corrected P-Value"].set(res.fdr_corrected_p_values, at);
    out["R2"].set(res.r_squared, at);

    // Progress: (done, total, est_left_seconds)
    const done = i + 1;
    const elapsed = (Date.now() - start_time) / 1000;
    const est_left = Math.max(0, (elapsed / done) * n_asvs - elapsed);
    progress(done, n_asvs, est_left);
  }
  return out;
};

function clear_processing() {
  session_state["processing"] = false;
  session_state["processing_method"] = null;
  clear_correlation_outputs();
}

function clear_correlation_outputs() {
  for (const key of [
    "target_results",
    "decoy_results",
    "Target_scores",
    "Decoy_scores",
    "filtered_target",
    "filtered_target_csv",
    "fig_histogram",
    "fig_fdr",
  ]) {
    session_state[key] = null;
  }

  session_state["run_fdr_clicked"] = false;
}

/** The rows [start, start + count) of a numeric frame as one row-major Float64Array. */
function rows_block(df, start, count) {
  const n = df.columns.length;
  const block = new Float64Array(count * n);
  df.columns.forEach((c, j) => {
    const values = df.data[c];
    for (let i = 0; i < count; i++) block[i * n + j] = values[start + i];
  });
  return block;
}

/**
 * Faster correlation calculation using parallel processing.
 *
 * Parameters
 * ----------
 * df : DataFrame
 *     Combined dataframe ((metabolites + omics) x samples).
 * metabolome_ft : DataFrame
 *     Metabolomics feature table (features in rows).
 * genome_ft : DataFrame
 *     Other omics feature table (features in rows).
 * num_workers : int
 *     Kept for the same call signature; the work runs in one Web Worker.
 * progress_callback : callable or None
 *     Function (done, total, est_left_seconds) for progress + ETA updates.
 *
 * Returns the per-ASV result tables of the Python version as one block:
 * { asv_names, metabolome_names, Estimate, P-value, BH-Corrected P-Value, R2 },
 * where the value for ASV i and metabolite j is at [i * n_metabolites + j].
 */
async function calculate_correlations_parallel(df, metabolome_ft, genome_ft, num_workers = 4, progress_callback = null) {
  const method = session_state["method"] || "pearson";

  const length_metabolome = metabolome_ft.shape[0];
  const length_genome = genome_ft.shape[0];

  const metabolome_names = metabolome_ft.index;
  const asv_names = genome_ft.index;

  // Extract metabolomics and ASV rows (one row of samples per feature)
  const metabolomics = rows_block(df, 0, length_metabolome);
  const asvs = rows_block(df, length_metabolome, length_genome);

  const result = await run_job("correlations", {
    method,
    metabolomics,
    asvs,
    n_samples: df.columns.length,
    n_metabolites: length_metabolome,
    n_asvs: length_genome,
  }, progress_callback);

  return { asv_names, metabolome_names, ...result };
}

/**
 * Melt a dictionary of correlation dataframes into a single dataframe.
 *
 * Parameters:
 * results: the per-ASV correlation results (see calculate_correlations_parallel).
 *
 * Returns:
 * DataFrame: A single dataframe with all correlation results.
 *
 * pandas stored the p-values as text (f"{x:.2e}"); here they stay numbers and
 * the column's format writes them the same way on screen and in files.
 */
const melt_correlation_results = cache_data(function melt_correlation_results(results, method = null) {
  const columns = ["Feature", "Variable", "Method", "Estimate", "P-value", "BH-Corrected P-Value", "R2"];

  if (!results || !results.asv_names || !results.asv_names.length) {
    return new DataFrame({
      columns,
      data: Object.fromEntries(columns.map((c) => [c, []])),
      dtypes: Object.fromEntries(columns.map((c) => [c, "object"])),
    });
  }

  // Like a Python dict: a repeated ASV name keeps its first place and its last values.
  const asv_rows = new Map();
  results.asv_names.forEach((asv_name, i) => asv_rows.set(asv_name, i));

  const L = results.metabolome_names.length;
  const total = asv_rows.size * L;
  const feature = new Array(total), variable = new Array(total);
  const out = {};
  for (const c of ["Estimate", "P-value", "BH-Corrected P-Value", "R2"]) out[c] = new Float64Array(total);

  let k = 0;
  for (const [asv_name, i] of asv_rows) {
    for (let j = 0; j < L; j++, k++) {
      feature[k] = results.metabolome_names[j]; // Index as Feature
      variable[k] = asv_name;                    // ASV name as Variable
      for (const c in out) out[c][k] = results[c][i * L + j];
    }
  }

  // Rearrange columns so Feature and Variable are first
  const data = { Feature: feature, Variable: variable, ...out };
  const dtypes = { Feature: "object", Variable: "object", Estimate: "float", "P-value": "object", "BH-Corrected P-Value": "object", R2: "float" };
  const ordered_columns = ["Feature", "Variable"];
  if (method !== null) {
    data["Method"] = new Array(total).fill(method);
    dtypes["Method"] = "object";
    ordered_columns.push("Method");
  }
  ordered_columns.push("Estimate", "P-value", "BH-Corrected P-Value", "R2");

  const p_format = (x) => fmt_e(x, 2);
  return new DataFrame({
    index: Array.from({ length: total }, (_, i) => String(i)),
    columns: ordered_columns,
    data,
    dtypes,
    formats: { "P-value": p_format, "BH-Corrected P-Value": p_format },
  });
});

/**
 * Interactive Streamlit widget for choosing and applying a transformation.
 *
 * Assumptions:
 * - Rows = features, columns = samples.
 * - Index (feature_ID) and any column named 'index' are not transformed.
 */
function apply_transformation(df, exclude_cols = null, key_prefix = "") {
  if (exclude_cols === null) exclude_cols = [];

  const method = st.radio(
    "Select Transformation for the second omics table",
    [
      "None",
      "Impute only (0s to 1)",
      "log2",
      "log10",
      "CLR",
      "Relative abundance",
      "Relative abundance (no imputation)",
    ],
    { horizontal: true, key: `${key_prefix}_transform_method` },
  );

  st.caption(
    "- **Impute only**: replace 0s with 1.\n" +
    "- **log2 / log10 / CLR**: will internally impute 0 → 1 before log.\n" +
    "- **Relative abundance**: will impute 0 → 1, then normalize each sample.\n" +
    "- **Relative abundance (no imputation)**: just normalize, keeps 0s as 0."
  );

  let df_transformed = df.copy();

  // Columns to actually transform (skip 'index' and any explicitly excluded)
  const exclude_set = new Set([...exclude_cols, "index"]);
  const cols_to_transform = df_transformed.columns.filter((c) => !exclude_set.has(c));

  // Helpers: X = df[cols_to_transform] (optionally with 0 -> 1), and putting columns back
  const X = (impute) => cols_to_transform.map((c) => Array.from(df_transformed.col(c), (v) => (impute && v === 0 ? 1 : v)));
  const put = (columns, dtype = "float") => {
    cols_to_transform.forEach((c, j) => { df_transformed = df_transformed.with_column(c, columns[j], dtype); });
  };

  if (method === "None") {
    st.info("No transformation applied.");
    return [df_transformed, method];
  }

  if (method === "Impute only (0s to 1)") {
    if (cols_to_transform.length) {
      const dtypes = cols_to_transform.map((c) => df_transformed.dtypes[c]);
      X(true).forEach((values, j) => {
        df_transformed = df_transformed.with_column(cols_to_transform[j], values, dtypes[j]);
      });
    }
    st.success("✅ Imputation applied (0 → 1).");
    return [df_transformed, method];
  }

  if (method === "log2") {
    if (cols_to_transform.length) put(X(true).map((col) => col.map(Math.log2)));
    st.success("✅ Applied log2 (with 0 → 1 imputation).");
    return [df_transformed, method];
  }

  if (method === "log10") {
    if (cols_to_transform.length) put(X(true).map((col) => col.map(Math.log10)));
    st.success("✅ Applied log10 (with 0 → 1 imputation).");
    return [df_transformed, method];
  }

  if (method === "CLR") {
    if (cols_to_transform.length) {
      const cols = X(true);
      const n_rows = df_transformed.shape[0];
      // geometric mean per row (the mean of the logs skips NaN, as pandas does)
      const gm = Array.from({ length: n_rows }, (_, i) => {
        let sum = 0, count = 0;
        for (const col of cols) {
          const v = Math.log(col[i]);
          if (!Number.isNaN(v)) { sum += v; count++; }
        }
        return Math.exp(sum / count);
      });
      put(cols.map((col) => col.map((v, i) => Math.log(v / gm[i]))));
    }
    st.success("✅ Applied CLR (with 0 → 1 imputation).");
    return [df_transformed, method];
  }

  if (method === "Relative abundance" || method === "Relative abundance (no imputation)") {
    const impute = method === "Relative abundance";
    if (cols_to_transform.length) {
      put(X(impute).map((col) => {
        let col_sum = 0;
        for (const v of col) if (!Number.isNaN(v)) col_sum += v;
        if (col_sum === 0) col_sum = NaN; // .replace(0, np.nan)
        return col.map((v) => v / col_sum);
      }));
    }
    st.success(impute
      ? "✅ Applied Relative abundance (with 0 → 1 imputation)."
      : "✅ Applied Relative abundance (no imputation).");
    return [df_transformed, method];
  }

  // Fallback (should never hit)
  st.warning("No valid transformation matched. Returning original data.");
  return [df, "None"];
}

/**
 * Function to estimate the size of the DataFrame in MB, as
 * df.memory_usage(deep=True) would: 8 bytes per number, and a pointer plus
 * the Python object for every cell of a text column.
 */
const estimate_df_size = cache_data(function estimate_df_size(df) {
  if (!(df instanceof DataFrame)) return 0;

  let bytes = 132; // RangeIndex
  for (const c of df.columns) {
    const values = df.data[c];
    if (df.is_numeric(c)) {
      bytes += 8 * values.length;
      continue;
    }
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v === null || (typeof v === "number" && Number.isNaN(v))) bytes += 8 + 24; // float('nan')
      else if (df.formats[c]) bytes += 8 + 49 + 8;                                    // e.g. '1.23e-05'
      else bytes += 8 + 49 + String(v).length;                                         // str
    }
  }
  return bytes / (1024 * 1024); // Convert to MB
});

// Function to convert DataFrame to CSV
function convert_df_to_csv(df) {
  return df.to_csv({ index: false });
}

/**
 * Estimate the time to complete the correlation run based on the number of correlations.
 */
function estimate_run_time(metabolome_df, genome_df) {
  const correlations = metabolome_df.shape[0] * genome_df.shape[0];

  // Create the base message
  let message = `🔹 Estimated correlations: <b>${fmt_int(correlations)}</b><br><br>`;
  let color;

  // Estimate time and adjust box color based on severity
  if (correlations <= 50000) {
    message += "⏳ It might take around <b>30s</b> to complete the run.";
    color = "#e6f7ff"; // Light blue
  } else if (correlations <= 100000) {
    message += "⏳ It might take around <b>1 min</b> to complete the run.";
    color = "#e6f7ff";
  } else if (correlations <= 500000) {
    message += "⏳ It might take around <b>2 mins</b> to complete the run.";
    color = "#e6f7ff";
  } else if (correlations <= 1000000) {
    message += "⏳ It might take around <b>5 mins</b> to complete the run.";
    color = "#fffbe6"; // Light yellow
  } else if (correlations <= 5000000) {
    message += "⏳ It might take around <b>10-15 mins</b> to complete the run.";
    color = "#fffbe6";
  } else if (correlations <= 10000000) {
    message += "⏳ It might take around <b>20 mins</b> to complete the run.";
    color = "#fffbe6";
  } else {
    message += "⏳ The run time might exceed <b>20 mins</b>.";
    color = "#fff1f0"; // Light red for very long times
  }

  // Final HTML message
  const styled_message = `
    <div style="
        background-color: ${color};
        padding: 20px;
        border-radius: 10px;
        text-align: center;
        border: 1px solid #d9d9d9;
        box-shadow: 2px 2px 5px rgba(0,0,0,0.05);
    ">
        ${message}
    </div>`;

  // Display the message using st.markdown with HTML support
  st.markdown(styled_message, { unsafe_allow_html: true });

  return correlations;
}

/**
 * Warn users when the pairwise correlation job is likely to be slow or memory-heavy.
 */
function warn_large_correlation_run(correlations, metabolome_count, omics_count) {
  if (correlations < 1_000_000) return;

  st.warning(
    "Large correlation run detected.\n\n" +
    `- First omics features: **${fmt_int(metabolome_count)}**\n` +
    `- Second omics features: **${fmt_int(omics_count)}**\n` +
    `- Pairwise correlations: **${fmt_int(correlations)}**\n\n` +
    "This run may take a long time and use substantial memory. " +
    "Consider applying the filters below before running Pearson/Spearman correlations."
  );
}

function generate_decoy(target_df) {
  let decoy_df = target_df.copy();

  // Shuffle each column independently
  for (const col of decoy_df.columns) {
    decoy_df = decoy_df.with_column(col, np_random.permutation(decoy_df.col(col)), decoy_df.dtypes[col]);
  }

  return decoy_df;
}

/**
 * Displays a styled message box showing the number of correlations before and after applying FDR cutoffs.
 */
function display_correlation_message(original_edges, filtered_edges) {
  // Message Content
  const message = `
        Number of correlations (edges) in the original edge table: <b>${fmt_int(original_edges)}</b><br><br>
        Number of correlations (edges) after applying FDR Cutoffs: <b>${fmt_int(filtered_edges)}</b>`;

  const color = "#f0f2f6";

  // Final Styled Message
  const styled_message = `
    <div style="
        background-color: ${color};
        padding: 20px;
        border-radius: 10px;
        text-align: center;
        border: 1px solid #7dd3fc;
        box-shadow: 2px 2px 5px rgba(0,0,0,0.05);
    ">
        ${message}
    </div>`;

  // Display the Styled Message in Streamlit
  st.markdown(styled_message, { unsafe_allow_html: true });
}

function corromics_feature_filtering_info() {
  const message = `
    <b>💡 Why filter features?</b><br><br>

    In this workflow, the first omics dataset (typically metabolomics) often contains a much
    larger number of features compared to the second dataset (e.g., microbiome). This can lead
    to a very large number of pairwise correlations, increasing runtime and noise.<br><br>

    Not all features are equally informative — many may be low-abundance, noisy, or show little
    variation across samples. Correlating all features can introduce random associations and
    make it harder to detect meaningful biological relationships.<br><br>

    Feature prioritization helps focus the analysis on relevant signals. You can filter features
    from the first omics dataset using our
    <a href="https://fbmn-statsguide.gnps2.org/" target="_blank">FBMN-STATS guide</a> to perform:<br>

    - Statistical tests (e.g., ANOVA, t-tests)<br>
    - PCA or Random Forest prioritization<br>
    - Simple intensity or variance-based filtering (provided here)<br><br>

    This step improves both performance and interpretability of downstream correlations.`;

  const styled_message = `
    <div style="
        background-color: #e0f2fe;
        border: 1px solid #d9d9d9;
        padding: 20px;
        border-radius: 10px;
        box-shadow: 2px 2px 5px rgba(0,0,0,0.05);
        line-height: 1.6;
        font-size: 16px;
    ">
        ${message}
    </div>`;

  st.markdown(styled_message, { unsafe_allow_html: true });
}
