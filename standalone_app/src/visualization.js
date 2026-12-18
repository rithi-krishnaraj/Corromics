// ===========================================================================
// src/visualization.py
// ===========================================================================

const CORROMICS_EXAMPLE_STANDARD_IDS = ["1873", "197", "1086", "256", "984", "31", "730", "3621"];
const CORROMICS_EXAMPLE_MICROBES = [
  "Flavobacterium pectinovorum",
  "Frigoribacterium faeni",
  "Pseudomonas koreensis",
  "Microbacterium proteolyticum",
  "Bacillus altitudinis",
  "Sphingomonas faeni",
  "Nocardioides cavernae",
  "Methylobacterium goesingense",
];

// plotly.py's named colorscales "RdBu" and "Viridis" (plotly.js has its own,
// different "RdBu", so the colours are given explicitly).
const PLOTLY_RDBU = ["rgb(103,0,31)", "rgb(178,24,43)", "rgb(214,96,77)", "rgb(244,165,130)", "rgb(253,219,199)",
  "rgb(247,247,247)", "rgb(209,229,240)", "rgb(146,197,222)", "rgb(67,147,195)", "rgb(33,102,172)", "rgb(5,48,97)"];
const PLOTLY_VIRIDIS = ["#440154", "#482878", "#3e4989", "#31688e", "#26828e", "#1f9e89", "#35b779", "#6ece58", "#b5de2b", "#fde725"];
const as_colorscale = (colors) => colors.map((c, i) => [i / (colors.length - 1), c]);

/**
 * A small pivot table: { rows, cols, z } with z[r][c] the mean Estimate of
 * that Feature / Variable pair (NaN where there is none).
 */
function pivot_mean(records, row_order, col_order, row_key, col_key) {
  const rpos = new Map(row_order.map((r, i) => [r, i]));
  const cpos = new Map(col_order.map((c, i) => [c, i]));
  const sum = row_order.map(() => new Float64Array(col_order.length));
  const count = row_order.map(() => new Float64Array(col_order.length));
  for (const rec of records) {
    const r = rpos.get(rec[row_key]), c = cpos.get(rec[col_key]);
    if (r === undefined || c === undefined) continue;
    sum[r][c] += rec.Estimate;
    count[r][c] += 1;
  }
  const z = sum.map((row, r) => Array.from(row, (s, c) => (count[r][c] ? s / count[r][c] : NaN)));
  return { rows: row_order, cols: col_order, z };
}

/** groupby(key)[Abs_Estimate].max().sort_values(ascending=False).head(n).index */
function strongest_groups(records, key, n) {
  const best = new Map();
  for (const rec of records) {
    if (!best.has(rec[key]) || rec.Abs_Estimate > best.get(rec[key])) best.set(rec[key], rec.Abs_Estimate);
  }
  return py_sorted([...best.keys()])
    .sort((a, b) => best.get(b) - best.get(a))
    .slice(0, n);
}

/** The Feature / Variable / Estimate rows of the scores with a numeric Estimate. */
function heatmap_records(scores) {
  const required_columns = ["Feature", "Variable", "Estimate"];
  if (!scores || !required_columns.every((c) => scores.has(c))) return [];
  const feature = scores.col("Feature"), variable = scores.col("Variable"), estimate = scores.col("Estimate");
  const records = [];
  for (let i = 0; i < feature.length; i++) {
    const e = Number(estimate[i]);
    if (feature[i] === null || variable[i] === null || Number.isNaN(e) || estimate[i] === null) continue;
    records.push({ Feature: String(feature[i]), Variable: String(variable[i]), Estimate: e, Abs_Estimate: Math.abs(e) });
  }
  return records;
}

function prepare_top_association_heatmap(scores, top_n = 50, max_rows = 30, max_cols = 30) {
  const plot_df = heatmap_records(scores);
  if (!plot_df.length) return null;

  // nlargest(top_n, "Abs_Estimate"), ties kept in their original order
  const top_pairs = plot_df
    .map((rec, i) => [rec, i])
    .sort((a, b) => b[0].Abs_Estimate - a[0].Abs_Estimate || a[1] - b[1])
    .slice(0, top_n)
    .map(([rec]) => rec);

  const row_order = strongest_groups(top_pairs, "Feature", max_rows);
  const col_order = strongest_groups(top_pairs, "Variable", max_cols);

  return pivot_mean(plot_df, row_order, col_order, "Feature", "Variable");
}

function parse_feature_id_text(feature_id_text, max_ids = 30) {
  if (!feature_id_text) return [];

  const raw_ids = feature_id_text.replaceAll(",", "\n").split(/\r?\n/);
  const feature_ids = [];
  for (let feature_id of raw_ids) {
    feature_id = feature_id.trim();
    if (feature_id && !feature_ids.includes(feature_id)) feature_ids.push(feature_id);
  }

  return feature_ids.slice(0, max_ids);
}

function _feature_id_prefix(feature_value) {
  return String(feature_value).split("_")[0];
}

function get_split_label_options(feature_values, separator) {
  if (!separator) return [];

  let max_parts = 0;
  for (const feature of feature_values) {
    max_parts = Math.max(max_parts, String(feature).split(separator).length);
  }

  return Array.from({ length: max_parts }, (_, i) => `name${i + 1}`);
}

function _split_feature_label(feature_value, separator, part_index) {
  const feature_text = String(feature_value);
  if (!separator) return feature_text;

  const parts = feature_text.split(separator);
  if (part_index >= 0 && part_index < parts.length && parts[part_index]) return parts[part_index];
  return feature_text;
}

function _normalize_variable_name(variable_value) {
  return String(variable_value).replaceAll("_", " ");
}

function _shorten_feature_labels(
  feature_values,
  label_mode = "Split by separator",
  separator = "_",
  split_part_index = 0,
) {
  const labels = [];
  const seen = {};
  for (const feature of feature_values) {
    let short_label = label_mode === "Original index"
      ? String(feature)
      : _split_feature_label(feature, separator, split_part_index);
    seen[short_label] = (seen[short_label] || 0) + 1;
    if (seen[short_label] > 1) short_label = `${short_label} (${seen[short_label]})`;
    labels.push(short_label);
  }
  return labels;
}

function prepare_selected_feature_heatmap(
  scores,
  selected_features,
  selected_variables = null,
  max_variables = 50,
) {
  if (!selected_features || !selected_features.length) return null;

  let plot_df = heatmap_records(scores).map((rec) => ({
    ...rec,
    Variable_Display: _normalize_variable_name(rec.Variable),
    Feature_ID: _feature_id_prefix(rec.Feature),
  }));
  selected_features = selected_features.map(String);
  plot_df = plot_df.filter((rec) => selected_features.includes(rec.Feature_ID));

  if (selected_variables && selected_variables.length) {
    selected_variables = selected_variables.map(String);
    plot_df = plot_df.filter((rec) => selected_variables.includes(rec.Variable_Display));
  }

  if (!plot_df.length) return null;

  const selected_order = [];
  for (const feature_id of selected_features) {
    for (const rec of plot_df) {
      if (rec.Feature_ID === feature_id && !selected_order.includes(rec.Feature)) selected_order.push(rec.Feature);
    }
  }

  let variable_order;
  if (selected_variables && selected_variables.length) {
    const present = new Set(plot_df.map((rec) => rec.Variable_Display));
    variable_order = selected_variables.filter((variable) => present.has(variable));
  } else {
    variable_order = strongest_groups(plot_df, "Variable_Display", max_variables);
  }

  return pivot_mean(plot_df, selected_order, variable_order, "Feature", "Variable_Display");
}

function build_association_heatmap(
  scores,
  method,
  {
    mode = "Top associations",
    selected_features = null,
    selected_variables = null,
    top_n = 50,
    max_rows = 30,
    max_cols = 30,
    feature_label_mode = "Split by separator",
    feature_label_separator = "_",
    feature_label_part_index = 0,
  } = {},
) {
  let heatmap_df;
  if (mode === "Selected feature IDs" || mode === "CorrOmics example standards") {
    heatmap_df = prepare_selected_feature_heatmap(scores, selected_features, selected_variables, max_cols);
  } else {
    heatmap_df = prepare_top_association_heatmap(scores, top_n, max_rows, max_cols);
  }

  if (!heatmap_df || !heatmap_df.rows.length || !heatmap_df.cols.length) return null;

  const signed_methods = ["pearson", "spearman", "sparcc", "joint_rpca"];
  const z_values = heatmap_df.z;
  const full_feature_names = heatmap_df.rows.map(String);
  const short_feature_labels = _shorten_feature_labels(
    full_feature_names,
    feature_label_mode,
    feature_label_separator,
    feature_label_part_index,
  );
  const variable_labels = heatmap_df.cols.map(String);
  let max_abs = Math.max(...z_values.flat().filter((v) => !Number.isNaN(v)).map(Math.abs));
  max_abs = !Number.isFinite(max_abs) || max_abs === 0 ? 1 : max_abs;

  const heatmap = {
    type: "heatmap",
    z: z_values.map((row) => row.map((v) => (Number.isNaN(v) ? null : v))),
    x: variable_labels,
    y: short_feature_labels,
    customdata: full_feature_names.map((feature_name) => variable_labels.map(() => feature_name)),
    colorbar: { title: { text: "Estimate" } },
    hovertemplate: "Feature: %{customdata}<br>Variable: %{x}<br>Estimate: %{z:.3f}<extra></extra>",
  };

  if (signed_methods.includes(method)) {
    Object.assign(heatmap, { colorscale: as_colorscale(PLOTLY_RDBU), zmin: -max_abs, zmax: max_abs, zmid: 0 });
  } else {
    Object.assign(heatmap, { colorscale: as_colorscale(PLOTLY_VIRIDIS), zmin: 0 });
  }

  const fig = { data: [heatmap], layout: {} };
  if (mode === "Selected feature IDs" || mode === "CorrOmics example standards") {
    const text_values = z_values.flat().map((value) => (Number.isNaN(value) ? "" : fmt_f(value, 2)));
    fig.data.push({
      type: "scatter",
      x: short_feature_labels.flatMap(() => variable_labels),
      y: short_feature_labels.flatMap((feature_label) => variable_labels.map(() => feature_label)),
      mode: "text",
      text: text_values,
      textfont: { color: "black", size: 12 },
      hoverinfo: "skip",
      showlegend: false,
    });
  }
  fig.layout = {
    height: Math.min(Math.max(450, 24 * heatmap_df.rows.length), 900),
    margin: { l: 10, r: 10, t: 30, b: 10 },
    xaxis: { title: { text: "" }, tickangle: 45, type: "category", automargin: true },
    yaxis: { title: { text: "" }, autorange: "reversed", type: "category", automargin: true },
  };
  return fig;
}
