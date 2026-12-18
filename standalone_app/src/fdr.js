// ===========================================================================
// src/fdr.py
// ===========================================================================

/**
 * np.arange(start, stop, step) for floats, filled the way numpy fills it:
 * the first two values are start and start + step, and value i is
 * start + i * (second - first).
 */
function np_arange(start, stop, step) {
  const length = Math.max(0, Math.ceil((stop - start) / step));
  const out = new Float64Array(length);
  if (length > 0) out[0] = start;
  if (length > 1) out[1] = start + step;
  const delta = out[1] - out[0];
  for (let i = 2; i < length; i++) out[i] = start + i * delta;
  return out;
}

/**
 * np.histogram(values, bins=edges)[0]: bin i holds edges[i] <= v < edges[i+1];
 * the last bin also holds v == edges[-1]. Values outside the edges (and NaN) are not counted.
 */
function np_histogram(values, edges) {
  const n_bins = edges.length - 1;
  const counts = new Float64Array(n_bins);
  const last = edges[n_bins];
  for (const v of values) {
    if (!(v >= edges[0] && v <= last)) continue;
    if (v === last) { counts[n_bins - 1]++; continue; }
    // binary search for the bin with edges[lo] <= v < edges[lo + 1]
    let lo = 0, hi = n_bins;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (edges[mid] <= v) lo = mid; else hi = mid;
    }
    counts[lo]++;
  }
  return counts;
}

function calculate_fdr(target, decoy, score_range = [-1, 1], bin_size = 0.001) {
  // Define bins based on specified range and bin size
  const bins = np_arange(score_range[0], score_range[1] + bin_size, bin_size);

  // Calculate target and decoy counts per bin
  const target_counts = np_histogram(target.col("Estimate"), bins);
  const decoy_counts = np_histogram(decoy.col("Estimate"), bins);

  // Calculate FDR for each bin
  const fdr_df = Array.from(target_counts, (_, i) => ({
    Range_min: bins[i],
    Range_max: bins[i + 1],
    Target_counts: target_counts[i],
    Decoy_counts: decoy_counts[i],
  }));

  const epsilon = 1e-10;

  // Separate positive and negative bins
  let positive_bins = fdr_df.filter((b) => b.Range_max >= 0).map((b) => ({ ...b }));
  const negative_bins = fdr_df.filter((b) => b.Range_max < 0).map((b) => ({ ...b }));

  // Calculate cumulative FDR for positive bins (0 to 1, forward order)
  positive_bins = positive_bins.reverse(); // Reverse order for cumulative sum
  let target_cum = 0, decoy_cum = 0;
  for (const b of positive_bins) {
    target_cum += b.Target_counts;
    decoy_cum += b.Decoy_counts;
    b.FDR = decoy_cum / (target_cum + epsilon + decoy_cum);
  }
  positive_bins = positive_bins.reverse(); // Restore original order

  // Calculate cumulative FDR for negative bins (-1 to 0)
  target_cum = 0;
  decoy_cum = 0;
  for (const b of negative_bins) {
    target_cum += b.Target_counts;
    decoy_cum += b.Decoy_counts;
    b.FDR = decoy_cum / (target_cum + epsilon + decoy_cum);
  }

  // Combine positive and negative bins
  return [...negative_bins, ...positive_bins];
}

function plot_fdr_figures(combined_fdr_df, target, decoy) {
  const range_min = combined_fdr_df.map((b) => b.Range_min);
  const fdr_pct = combined_fdr_df.map((b) => b.FDR * 100);

  // Plot FDR Curve
  const fig_fdr = { data: [], layout: { shapes: [] } };
  fig_fdr.data.push({
    type: "scatter",
    x: range_min,
    y: fdr_pct,
    mode: "markers",
    name: "FDR Score",
  });

  // FDR Thresholds
  const fdr_thresholds = [1, 5, 10];
  const colors = ["green", "orange", "red"];

  // Add threshold lines
  fdr_thresholds.forEach((fdr_value, k) => {
    const color = colors[k];
    fig_fdr.layout.shapes.push({
      type: "line",
      x0: Math.min(...range_min),
      x1: Math.max(...range_min),
      y0: fdr_value,
      y1: fdr_value,
      line: { color, width: 1, dash: "dash" },
      name: `${fdr_value}% FDR`,
    });

    const tolerance = 0.8; // Tolerance for threshold markers
    const threshold_points = combined_fdr_df.filter(
      (b) => b.FDR * 100 >= fdr_value - tolerance && b.FDR * 100 <= fdr_value + tolerance
    );

    fig_fdr.data.push({
      type: "scatter",
      x: threshold_points.map((b) => b.Range_min),
      y: threshold_points.map((b) => b.FDR * 100),
      mode: "markers",
      marker: { color, size: 10, symbol: "circle-open" },
      name: `${fdr_value}% Threshold`,
    });
  });

  Object.assign(fig_fdr.layout, {
    title: { text: "Overlay of FDR Score for Target-Decoy Sets" },
    xaxis: { title: { text: "Correlation Score Range" } },
    yaxis: { title: { text: "FDR (%)" } },
    width: 900,
    height: 500,
  });

  // Plot Histograms
  const fig_histogram = {
    data: [
      {
        type: "histogram",
        x: Array.from(target.col("Estimate")),
        name: "Target",
        xbins: { start: -1, end: 1, size: 0.1 },
        opacity: 0.7,
        marker: { color: "blue" },
      },
      {
        type: "histogram",
        x: Array.from(decoy.col("Estimate")),
        name: "Decoy",
        xbins: { start: -1, end: 1, size: 0.1 },
        opacity: 0.3,
        marker: { color: "red" },
      },
    ],
    layout: {
      title: { text: "Histogram of Target vs. Decoy Scores" },
      xaxis: { title: { text: "Correlation Score Range" }, range: [-1, 1] },
      yaxis: { title: { text: "Frequency" } },
      barmode: "overlay",
      width: 900,
      height: 500,
    },
  };

  return [fig_fdr, fig_histogram];
}
