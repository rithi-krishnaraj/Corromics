// ===========================================================================
// src/fileselection.py
//
// Not ported because no page uses them: standardize_other_omics_ft,
// display_dataframe_with_toggle, clean_up_omics_md, clean_up_omics_ft,
// check_rows.
// ===========================================================================

const patterns = [
  ["m/z", "mz", "mass over charge"],
  ["rt", "retention time", "retention-time", "retention_time"],
];

const allowed_formats = "Allowed formats: csv (comma separated), tsv (tab separated), txt (tab separated), xlsx (Excel file).";

/**
 * Check if any of the given options are present in the string.
 * Exclude any string containing "mzml".
 */
function string_overlap(string, options) {
  if (string.includes("mzml") || string.includes("mzxml")) return false;
  return options.some((option) => string.includes(option));
}

/**
 * Load example datasets into Streamlit's session state.
 */
async function load_example() {
  // Reset session state data
  for (const key of ["md", "ft", "omics_ft"]) session_state[key] = null;

  await wait(prepare_example_files([
    "example-data/metadata_example.csv",
    "example-data/Normalised_Quant_table.csv",
    "example-data/asv_16s_table_with_taxonomic_levels.csv",
  ]));
  session_state["md"] = open_df("example-data/metadata_example.csv").set_index("filename");
  session_state["ft"] = open_df("example-data/Normalised_Quant_table.csv").set_index("feature_ID");
  session_state["omics_ft"] = open_df("example-data/asv_16s_table_with_taxonomic_levels.csv").set_index("feature_ID");
  session_state["input_dataset"] = "example";
}

/**
 * Load example datasets into Streamlit's session state.
 */
async function load_corromics_example() {
  // Reset session state data
  for (const key of ["md", "ft", "omics_ft"]) session_state[key] = null;

  await wait(prepare_example_files([
    "example-data/20260304_Corromics_metadata.csv",
    "example-data/20260304_Corromics_webapp_ft_input.csv",
    "example-data/20260304_Corromics_webapp_otu_input.csv",
  ]));
  session_state["md"] = open_df("example-data/20260304_Corromics_metadata.csv").set_index("filename");
  session_state["ft"] = open_df("example-data/20260304_Corromics_webapp_ft_input.csv").set_index("feature_ID");
  session_state["omics_ft"] = open_df("example-data/20260304_Corromics_webapp_otu_input.csv").set_index("feature_ID");
  session_state["input_dataset"] = "corromics_manuscript_example";
}

/**
 * Load and process metadata. Set 'filename' as the index if present.
 * Parameters: md_file (file): The metadata file.
 * Returns: Processed metadata.
 */
const load_md = cache_data(function load_md(md_file) {
  const md = open_df(md_file).set_index("filename");
  return md;
});

/**
 * Load and process the feature table.
 * Parameters: ft_file (file): The feature table file.
 * Returns: Processed feature table.
 */
const load_ft = cache_data(function load_ft(ft_file) {
  let ft = open_df(ft_file).set_index("feature_ID");
  ft = ft.dropna_cols("any"); // Drop columns with missing values
  return ft;
});

/**
 * Process FBMN-Stats feature table:
 * - Remove metadata columns (keep only feature columns starting with a digit)
 * - Detect sample identifiers from index
 * - Map sample IDs to full filenames (e.g. 'spiked_1.mzML') using metadata
 * - Transpose so rows = features, cols = samples
 * - Set index name to 'feature_ID'
 */
function load_ft_from_statsapp(ft_df, md_df) {
  // --- 1. Use first column as sample IDs and drop it from data ---
  const sample_col = ft_df.columns[0];
  const sample_ids = Array.from(ft_df.col(sample_col), (v) => py_str(v, ft_df.dtypes[sample_col]));
  ft_df = ft_df.drop([sample_col])._with({ index: sample_ids });

  // --- 2. Get filenames from metadata (index = filename) ---
  if (md_df.index_name === null) {
    st.error("Metadata index is not set. Please set it to the 'filename' column.");
    return null;
  }

  const md_filenames = md_df.index.map(String);
  const md_basenames = md_filenames.map((f) => (f.includes(".") ? f.slice(0, f.lastIndexOf(".")) : f));
  const basename_to_full = new Map(md_basenames.map((b, i) => [b, md_filenames[i]]));

  // --- 3. Keep only feature columns (start with a digit) ---
  const is_feature_col = (col) => {
    const col_str = String(col).trim();
    return col_str.length > 0 && /\d/.test(col_str[0]);
  };

  const feature_cols = ft_df.columns.filter(is_feature_col);
  if (!feature_cols.length) {
    st.error(
      "No feature columns detected in FBMN-Stats table " +
      "(no columns starting with a digit)."
    );
    return null;
  }

  const ft = ft_df.select(feature_cols);

  // --- 4. Map sample IDs (index) to full filenames ---
  const new_index = [];
  const missing = [];

  for (const idx of ft.index) {
    if (basename_to_full.has(idx)) {
      new_index.push(basename_to_full.get(idx)); // e.g. file1 -> file1.mzML
    } else {
      new_index.push(idx);
      missing.push(idx);
    }
  }

  if (missing.length) {
    st.warning(
      `${missing.length} sample(s) could not be matched to metadata filenames. ` +
      `Example unmatched: ${py_list(missing.slice(0, 5))}`
    );
  }

  const ft_t = ft._with({ index: new_index }).transpose();
  ft_t.index_name = "feature_ID";

  return ft_t;
}

/**
 * Process MZmine feature table:
 * - Features are rows, samples are columns
 * - Build feature_ID from 'row ID', 'row m/z', 'row retention time'
 * - Set feature_ID as index
 * - Match sample columns to metadata filenames (md_df.index)
 *   * If metadata filenames contain 'Peak area' -> match directly
 *   * Otherwise, strip ' Peak area' suffix from MZmine column names
 *     when matching and rename columns to metadata filenames.
 */
function load_ft_from_mzmine(ft_df, md_df) {
  // --- 1. Check required columns ---
  const required_cols = ["row ID", "row m/z", "row retention time"];
  const missing_req = required_cols.filter((c) => !ft_df.has(c));
  if (missing_req.length) {
    st.error(`MZmine feature table is missing required columns: ${py_list(missing_req)}`);
    return null;
  }

  // Metadata must use filenames as index
  if (md_df.index_name === null) {
    st.error(
      "Metadata index is not set.\n" +
      "Please ensure the metadata table uses the filename column as its index."
    );
    return null;
  }

  let ft = ft_df.copy();

  // --- 2. Build feature_ID and set as index ---
  const as_str = (c) => Array.from(ft.col(c), (v) => py_str(v, ft.dtypes[c]));
  const ids = as_str("row ID"), mzs = as_str("row m/z"), rts = as_str("row retention time");
  ft = ft.with_column("feature_ID", ids.map((id, i) => `${id}_${mzs[i]}_${rts[i]}`), "object");

  ft = ft.set_index("feature_ID");

  // Drop the original ID/mz/RT columns
  ft = ft.drop(required_cols);

  // --- 3. Prepare metadata filenames and Peak area logic ---
  const md_filenames = new Set(md_df.index.map(String));
  const md_has_peak_area = [...md_filenames].some((s) => s.toLowerCase().includes("peak area"));

  const sample_cols = [];
  const rename_map = {}; // old_col -> new_col (metadata filename)
  let info_msg;

  // --- 4. Select and align sample columns ---
  if (md_has_peak_area) {
    // Case 1: metadata filenames already include 'Peak area' – match directly
    for (const c of ft.columns) {
      if (md_filenames.has(String(c))) sample_cols.push(c);
    }
    info_msg = "Matching MZmine columns directly to metadata filenames.";
  } else {
    // Case 2: metadata filenames do NOT include 'Peak area'
    // Strip ' Peak area' suffix from MZmine column names when matching
    for (const c of ft.columns) {
      const c_str = String(c);
      const lower = c_str.toLowerCase();
      let base = c_str;

      // remove ' peak area' suffix at the end, case-insensitive
      const suffix = " peak area";
      if (lower.endsWith(suffix)) base = c_str.slice(0, c_str.length - suffix.length).trimEnd();

      if (md_filenames.has(base)) {
        sample_cols.push(c);
        rename_map[c] = base; // rename to pure filename
      }
    }

    info_msg = (
      "Matching MZmine columns to metadata filenames after stripping " +
      "' Peak area' suffix where present."
    );
  }

  if (sample_cols.length) st.info(info_msg);

  const dropped_cols = ft.columns.filter((c) => !sample_cols.includes(c));
  if (dropped_cols.length) {
    st.info(
      `Dropping ${dropped_cols.length} non-sample columns from MZmine table ` +
      "(not present in metadata filenames)."
    );
  }

  // Keep only matching columns
  ft = ft.select(sample_cols);

  // Apply renaming (for the non-peak-area metadata case)
  if (Object.keys(rename_map).length) ft = ft.rename(rename_map);

  return ft;
}

/**
 * Load and process the quantification table from proteomics/genomics study.
 */
function load_omics_ft(omics_ft_file) {
  // 1) Read file into DataFrame
  let df = open_df(omics_ft_file);
  if (df === null || df.empty) return df;

  // 2) Standardize first column as feature_ID
  const first_col = df.columns[0];
  if (first_col !== "feature_ID") df = df.rename({ [first_col]: "feature_ID" });

  df = df.set_index("feature_ID");
  return df;
}

/**
 * Display Metadata, Metabolomics FT, and Other Omics FT
 * in three tabs with shape info and full table view.
 */
function show_input_tables_in_tabs() {
  const tab_defs = [
    ["md", "Metadata"],
    ["ft", "Metabolomics Feature Table"],
    ["omics_ft", "Other Omics Feature Table"],
  ];

  const tabs = st.tabs(tab_defs.map(([, label]) => label));

  tab_defs.forEach(([key, label], i) => {
    within(tabs[i], () => {
      const df = session_state[key];

      if (df instanceof DataFrame && !df.empty) {
        // Show shape info
        const [num_rows, num_cols] = df.shape;
        st.caption(`${num_rows} rows × ${num_cols} columns`);

        // Show full dataframe
        st.dataframe(df, { use_container_width: true });
      } else {
        st.info(`${label} not loaded yet.`);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Cleanup functions
// ---------------------------------------------------------------------------

const MS_EXTENSIONS = String.raw`\.mzml|\.mzxml|\.mzdata|\.raw|\.cdf|\.wiff|\.d`;

function canon_name(x) {
  if (x === null || x === undefined) return "";
  x = String(x).trim();

  // remove common suffixes & extensions
  x = x.replace(new RegExp(MS_EXTENSIONS, "gi"), "");
  x = x.replaceAll(" Peak area", "");

  // normalize whitespace and separators
  x = x.replace(/\s+/g, "_");     // spaces/tabs -> underscore
  x = x.replace(/_+/g, "_");      // collapse multiple underscores
  x = x.replace(/^_+|_+$/g, "").toLowerCase(); // consistent casing

  return x;
}

const clean_up_md = cache_data(function clean_up_md(md) {
  // Remove rows with missing filenames
  md = md.dropna_rows("any", ["ATTRIBUTE_Corromics_filename"]);

  // Remove rows where all values are NA
  md = md.dropna_rows("all");

  // Normalize metadata filename column
  const filename_dtype = md.dtypes["ATTRIBUTE_Corromics_filename"];
  md = md.with_column("ATTRIBUTE_Corromics_filename",
    Array.from(md.col("ATTRIBUTE_Corromics_filename"), (v) => canon_name(py_str(v, filename_dtype))), "object");

  // Normalize metadata index as well
  md = md._with({ index: md.index.map(canon_name) });

  // Clean string columns (spaces → underscores, lowercase)
  for (const col of md.columns) {
    if (md.dtypes[col] === "object") {
      md = md.with_column(col, md.col(col).map(
        (x) => (typeof x === "string" ? x.trim().replace(/\s+/g, "_").toLowerCase() : x)
      ), "object");
    }
  }

  return md;
});

const clean_up_ft = cache_data(function clean_up_ft(ft) {
  ft = ft.dropna_rows("all");

  // filter columns by extension ONLY if at least one such column exists
  const has_ext = ft.columns.some((c) => new RegExp(MS_EXTENSIONS, "i").test(c));
  if (has_ext) ft = ft.select(ft.columns.filter((c) => new RegExp(MS_EXTENSIONS, "i").test(c)));

  ft = ft.rename((c) => (c === "feature_ID" ? c : canon_name(c)));

  return ft;
});

function check_columns(md, ft) {
  if (JSON.stringify(py_sorted(ft.columns)) !== JSON.stringify(py_sorted(md.index))) {
    st.warning("Not all files are present in both metadata & feature table.");

    // Find and remove columns in 'ft' that are not in the index of 'md'
    const md_index = new Set(md.index);
    const ft_cols_not_in_md = ft.columns.filter((col) => !md_index.has(col));
    if (ft_cols_not_in_md.length) {
      st.warning(
        `These ${ft_cols_not_in_md.length} columns of feature table are not present in metadata column **'ATTRIBUTE_Corromics_filename'** and will be removed from the feature table:\n\n` +
        `\n\n${ft_cols_not_in_md.join(", ")}`
      );

      ft = ft.drop(ft_cols_not_in_md);
    }

    // Find and remove rows in 'md' that are not in the columns of 'ft'
    const ft_columns = new Set(ft.columns);
    const md_rows_not_in_ft = md.index.filter((row) => !ft_columns.has(row));
    if (md_rows_not_in_ft.length) {
      st.warning(
        `These ${md_rows_not_in_ft.length} rows of metadata table are not present in feature table and will be removed from the metadata table:\n${md_rows_not_in_ft.join(", ")}`
      );
      md = md.filter(md.index.map((row) => ft_columns.has(row)));
    }
  }
  return [md, ft];
}

const inside_levels = cache_data(function inside_levels(df) {
  const result = [];

  for (const col of df.columns) {
    // Convert all values to string for stable display and sorting across pandas versions.
    const values = Array.from(df.col(col), (v) => py_str(v, df.dtypes[col]));

    // Create a dictionary of levels and counts (including NaN)
    const level_count_dict = new Map();
    for (const v of values) level_count_dict.set(v, (level_count_dict.get(v) || 0) + 1);

    // Sort levels alphabetically, keeping missing values visible first.
    const sorted_levels = [...level_count_dict.keys()].sort((a, b) => {
      const ka = a.toLowerCase() !== "nan", kb = b.toLowerCase() !== "nan";
      if (ka !== kb) return ka ? 1 : -1;
      return py_compare(a.toLowerCase(), b.toLowerCase());
    });

    // Extract counts corresponding to the sorted levels
    const sorted_counts = sorted_levels.map((level) => level_count_dict.get(level));

    // Append to result
    result.push({ ATTRIBUTES: col, LEVELS: sorted_levels, COUNTS: sorted_counts });
  }

  // Convert to DataFrame
  return new DataFrame({
    index: result.map((_, i) => String(i)),
    columns: ["ATTRIBUTES", "LEVELS", "COUNTS"],
    data: {
      ATTRIBUTES: result.map((r) => r.ATTRIBUTES),
      LEVELS: result.map((r) => r.LEVELS),
      COUNTS: result.map((r) => r.COUNTS),
    },
    dtypes: { ATTRIBUTES: "object", LEVELS: "object", COUNTS: "object" },
  });
});

/**
 * Orders the relevant columns based on a predefined taxonomic hierarchy.
 *
 * Parameters:
 * relevant_columns (list): List of column names to be ordered.
 *
 * Returns:
 * list: Ordered list of column names.
 */
function order_taxonomic_columns(relevant_columns) {
  // Predefined taxonomic hierarchy
  const hierarchy = [
    "domain", "domains",
    "kingdom", "kingdoms",
    "phylum", "phyla",
    "class", "classes",
    "order", "orders",
    "family", "families",
    "genus", "genera",
    "species",
  ];

  // Function to determine the hierarchy position of a column
  const get_order = (column) => {
    const column_lower = column.toLowerCase(); // Convert to lowercase for comparison
    for (let i = 0; i < hierarchy.length; i++) {
      if (column_lower.includes(hierarchy[i])) return i;
    }
    return hierarchy.length; // Place unmatched columns at the end
  };

  // Sort relevant columns based on the hierarchy (a stable sort, like Python's sorted)
  return [...relevant_columns].sort((a, b) => get_order(a) - get_order(b));
}

/**
 * Bins the DataFrame based on a selected taxonomic level and sums the remaining columns.
 *
 * Parameters:
 * df (pd.DataFrame): The input DataFrame with taxonomic columns and numeric columns to sum.
 * taxonomic_level (str): The taxonomic level to bin by (e.g., "Domain", "Phylum", "Genus").
 *
 * Returns:
 * pd.DataFrame: The binned DataFrame.
 */
const bin_by_taxonomic_level = cache_data(function bin_by_taxonomic_level(df, taxonomic_level) {
  const taxonomic_columns = session_state["taxonomic_order"] || [];

  // Ensure the taxonomic level is valid
  if (!taxonomic_columns.includes(taxonomic_level)) {
    throw new Error(`Invalid taxonomic level: ${taxonomic_level}. Must be one of ${py_list(taxonomic_columns)}.`);
  }

  // Find the index of the taxonomic level
  const level_index = taxonomic_columns.indexOf(taxonomic_level);

  // Filter rows where any of the taxonomic columns up to the selected level are NaN
  const taxonomic_columns_to_check = taxonomic_columns.slice(0, level_index + 1);
  df = df.dropna_rows("any", taxonomic_columns_to_check);

  // Create a combined column for grouping
  const group_column = taxonomic_columns_to_check.join("_");
  const parts = taxonomic_columns_to_check.map((c) => Array.from(df.col(c), (v) => py_str(v, df.dtypes[c])));
  df = df.with_column(group_column, df.index.map((_, i) => parts.map((p) => p[i]).join("_")), "object");

  // Group by the combined column and sum the numeric values (groups sorted by name)
  const numeric_columns = df.columns.filter((c) => df.is_numeric(c));
  const groups = new Map();
  df.col(group_column).forEach((g, i) => {
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(i);
  });
  const group_names = py_sorted([...groups.keys()]);

  const data = {}, dtypes = {};
  // binned_df.reset_index(inplace=True) adds the running number as an 'index' column
  data["index"] = group_names.map((_, i) => i);
  dtypes["index"] = "int";
  for (const c of numeric_columns) {
    const values = df.col(c);
    data[c] = group_names.map((g) => groups.get(g).reduce((s, i) => (Number.isNaN(values[i]) ? s : s + values[i]), 0));
    dtypes[c] = df.dtypes[c];
  }
  let binned_df = new DataFrame({
    index: group_names, columns: ["index", ...numeric_columns], data, dtypes, index_name: group_column,
  });

  // Add 'Overall_sum' column
  binned_df = binned_df.with_column("Overall_sum", binned_df.row_sums(numeric_columns), sum_dtype(binned_df, numeric_columns));

  return binned_df;
});

const bin_by_flat_id = cache_data(function bin_by_flat_id(df) {
  // Step 1: Drop fully empty rows and columns
  const df_clean = df.dropna_rows("all").dropna_cols("all");

  // Step 2: Keep only numeric columns
  const numeric_df = df_clean.select_dtypes_number();

  // Step 3: Add overall sum across numeric values
  // Step 4: Return DataFrame with original index
  return numeric_df.with_column("Overall_sum", numeric_df.row_sums(), sum_dtype(numeric_df, numeric_df.columns));
});

/** The dtype of a row sum over these columns: int if they are all int. */
function sum_dtype(df, cols) {
  return cols.every((c) => df.dtypes[c] === "int") ? "int" : "float";
}

/**
 * Adds UI widgets to filter a DataFrame by 'Overall_sum' column.
 *
 * Parameters:
 *     df (DataFrame): Must contain an 'Overall_sum' column.
 *     exclude_cols (list): Columns to exclude from later transformations.
 *     label_prefix (str): Optional label prefix to distinguish keys if re-used in multiple places.
 *
 * Returns:
 *     filtered_df (DataFrame): DataFrame filtered by threshold sliders.
 *     exclude_cols (list): The columns to exclude in downstream processing.
 */
function filter_by_overall_sum(df, exclude_cols = null, label_prefix = "") {
  if (exclude_cols === null) exclude_cols = ["index", "Overall_sum"];

  const max_overall_sum = nanmax(df.col("Overall_sum"));
  const [filter_col1, filter_col2] = st.columns(2);

  within(filter_col1, () => {
    session_state[`${label_prefix}filter_threshold_below`] = st.number_input(
      "**Filter out data with reads/intensities below the user input. Press Enter to apply.**", {
        min_value: 0.0,
        value: 0.0,
        step: 1e-8,
        format: "%.2e",
        help: "**All variables with a total read/intensity below this threshold will be removed from analysis.**",
        key: `${label_prefix}filter_below`,
      });
  });

  within(filter_col2, () => {
    session_state[`${label_prefix}filter_threshold_above`] = st.number_input(
      "**Filter out data with reads/intensities above this value. Press Enter to apply.**", {
        max_value: max_overall_sum,
        value: max_overall_sum,
        step: 0.01,
        help: "**All variables with a total read/intensity ABOVE this threshold will be removed from analysis.**",
        key: `${label_prefix}filter_above`,
      });
  });

  const below = session_state[`${label_prefix}filter_threshold_below`];
  const above = session_state[`${label_prefix}filter_threshold_above`];
  const overall_sum = df.col("Overall_sum");
  const filtered_df = df.filter(overall_sum.map((v) => v > below && v <= above));

  return [filtered_df, exclude_cols];
}

/**
 * Adds UI widgets to filter a DataFrame by 'Variance' column (LOW variance removal only).
 *
 * Parameters:
 *     df (DataFrame): Must contain a 'Variance' column.
 *     exclude_cols (list): Columns to exclude from later transformations.
 *     label_prefix (str): Optional label prefix to distinguish keys if reused.
 *
 * Returns:
 *     filtered_df (DataFrame)
 *     exclude_cols (list)
 */
function filter_by_variance(df, exclude_cols = null, label_prefix = "") {
  if (exclude_cols === null) exclude_cols = ["index", "Variance"];

  let min_variance = nanmin(df.col("Variance"));
  let max_variance = nanmax(df.col("Variance"));

  // --- UI ---
  const [col_min, col_max] = st.columns([1, 1]);

  within(col_min, () => {
    min_variance = st.number_input("**Minimum variance threshold**", {
      min_value: 0.0,
      value: min_variance,
      step: 1e-8,
      format: "%.2e",
      help: "Features with variance below this threshold will be removed.",
      key: `${label_prefix}variance_min`,
    });
  });

  within(col_max, () => {
    max_variance = st.number_input("**Maximum variance threshold**", {
      max_value: max_variance,
      value: max_variance,
      step: 0.01,
      help: "Features with variance above this threshold will be removed.",
      key: `${label_prefix}variance_max`,
    });
  });

  // --- filtering ---
  const variance = df.col("Variance");
  const filtered_df = df.filter(variance.map((v) => v >= min_variance && v <= max_variance));

  return [filtered_df, exclude_cols];
}

// ---------------------------------------------------------------------------
// Small Python-isms used above
// ---------------------------------------------------------------------------

/** Python's < for two strings (by code point) or two numbers. */
function py_compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** sorted(values) */
function py_sorted(values) {
  return [...values].sort(py_compare);
}

/** str(list), e.g. ['a', 'b'] */
function py_list(values) {
  return py_str(values);
}

/** Series.max() / .min(): NaN is skipped; NaN if nothing is left. */
function nanmax(values) {
  let m = NaN;
  for (const v of values) if (!Number.isNaN(v) && !(v <= m)) m = v;
  return m;
}

function nanmin(values) {
  let m = NaN;
  for (const v of values) if (!Number.isNaN(v) && !(v >= m)) m = v;
  return m;
}
