// ===========================================================================
// src/correlation_sections.py
// ===========================================================================

function association_heatmap_section(target_scores, method) {
  st.subheader("Association Heatmap");
  const heatmap_modes = ["Top associations", "Selected feature IDs"];
  if (session_state["input_dataset"] === "corromics_manuscript_example") {
    heatmap_modes.push("CorrOmics example standards");
  }

  const heatmap_mode = st.radio("Heatmap mode", heatmap_modes, { horizontal: true, key: "heatmap_mode" });

  let selected_heatmap_features = [];
  let selected_heatmap_variables = null;
  let heatmap_top_n = 50;
  let heatmap_max_rows = 30;
  let heatmap_max_cols = 30;
  let heatmap_label_mode = "Split by separator";
  let heatmap_label_separator = "_";
  let heatmap_label_part_index = 0;

  const [heatmap_col1, heatmap_col2] = st.columns(2);
  within(heatmap_col1, () => {
    if (heatmap_mode === "Top associations") {
      heatmap_top_n = st.select_slider("Number of top associations", {
        options: [50, 100, 250, 500],
        value: 100,
        key: "heatmap_top_n",
        help: "Associations are ranked by absolute Estimate.",
      });
      heatmap_max_rows = st.slider("Maximum feature rows", {
        min_value: 5,
        max_value: 50,
        value: 30,
        step: 5,
        key: "heatmap_max_rows",
      });
    } else if (heatmap_mode === "Selected feature IDs") {
      const feature_id_text = st.text_area("Feature IDs", {
        key: "heatmap_feature_ids",
        placeholder: "Paste up to 30 feature IDs, one per line or separated by commas",
        height: 120,
      });
      selected_heatmap_features = parse_feature_id_text(feature_id_text, 30);
      const entered_ids = feature_id_text
        ? feature_id_text.replaceAll(",", "\n").split(/\r?\n/).map((id) => id.trim()).filter(Boolean)
        : [];
      if (entered_ids.length > 30) st.warning("Only the first 30 feature IDs will be used for the heatmap.");
    } else {
      selected_heatmap_features = CORROMICS_EXAMPLE_STANDARD_IDS;
      selected_heatmap_variables = CORROMICS_EXAMPLE_MICROBES;
      st.info("Using the CorrOmics example standard metabolites and microbes in a fixed order.");
    }
  });

  within(heatmap_col2, () => {
    if (heatmap_mode !== "CorrOmics example standards") {
      heatmap_max_cols = st.slider("Maximum variable columns", {
        min_value: 5,
        max_value: 50,
        value: 30,
        step: 5,
        key: "heatmap_max_cols",
        help: "Variables are ranked by their strongest absolute Estimate among the plotted features.",
      });
    }
    heatmap_label_mode = st.radio("Feature row labels", ["Split by separator", "Original index"], {
      horizontal: true,
      key: "heatmap_label_mode",
      help: "Choose whether the heatmap y-axis shows the original feature index or one part of a separated feature name.",
    });
    if (heatmap_label_mode === "Split by separator") {
      heatmap_label_separator = st.text_input("Separator in feature index", {
        value: "_",
        max_chars: 10,
        key: "heatmap_label_separator",
        help: "For an index like 1231_gzefdw_453, use _ to create name1=1231, name2=gzefdw, name3=453.",
      });
      const feature_label_source = target_scores.has("Feature")
        ? [...new Set(target_scores.col("Feature").filter((f) => f !== null).map(String))]
        : [];
      let heatmap_label_options = get_split_label_options(feature_label_source, heatmap_label_separator);
      if (!heatmap_label_options.length) heatmap_label_options = ["name1"];
      const heatmap_label_part = st.selectbox("Show split field", heatmap_label_options, {
        index: 0,
        key: "heatmap_label_part",
        help: "Default is name1, the first value before the separator.",
      });
      heatmap_label_part_index = heatmap_label_options.indexOf(heatmap_label_part);
    }
  });

  const heatmap_fig = build_association_heatmap(target_scores, method, {
    mode: heatmap_mode,
    selected_features: selected_heatmap_features,
    selected_variables: selected_heatmap_variables,
    top_n: heatmap_top_n,
    max_rows: heatmap_max_rows,
    max_cols: heatmap_max_cols,
    feature_label_mode: heatmap_label_mode,
    feature_label_separator: heatmap_label_separator,
    feature_label_part_index: heatmap_label_part_index,
  });

  if (heatmap_fig !== null) {
    st.plotly_chart(heatmap_fig, { use_container_width: true });
  } else if (heatmap_mode !== "Top associations" && selected_heatmap_features.length) {
    st.info("No matching Feature IDs were found in the current target scores.");
  } else if (heatmap_mode === "Selected feature IDs") {
    st.info("Enter feature IDs to generate a selected-feature heatmap.");
  } else {
    st.info("No numeric Estimate values are available for the heatmap.");
  }
}

/** The blue "Run" / "Apply FDR" buttons (stylable_container in the Streamlit app). */
const RUN_BUTTON = "run";
/** The red "Reset FDR Analysis" button. */
const RESET_BUTTON = "reset";

function false_discovery_rate_section(method) {
  st.markdown("## False Discovery Rate");

  if (method === "sparcc") {
    st.warning(
      "SparCC produces correlation estimates for compositional data, but this app does not currently compute calibrated SparCC **p-values**. " +
      "The target-decoy FDR approach used for Pearson/Spearman has not yet been validated for SparCC results. " +
      "Because FDR filtering is unavailable for SparCC here, a decoy result table is not generated. " +
      "Please interpret SparCC estimates as exploratory association scores."
    );
  } else if (method === "joint_rpca") {
    st.warning(
      "FDR filtering is currently disabled for Joint-RPCA. Joint-RPCA scores are loading-space associations from " +
      "a joint ordination, not raw abundance correlations with calibrated p-values. Please interpret them as " +
      "exploratory feature-concordance scores. A decoy result table is not generated for Joint-RPCA."
    );
  }

  const run_fdr_button_clicked = st.button("Apply FDR", {
    key: "run_fdr",
    kind: RUN_BUTTON,
    disabled: (session_state["no_correlations"] || 0) >= session_state.max_corr
      || ["sparcc", "joint_rpca"].includes(method),
  });

  if (!("run_fdr_clicked" in session_state)) session_state["run_fdr_clicked"] = false;
  if (!("neg_fdr_cutoff" in session_state)) session_state["neg_fdr_cutoff"] = -0.5;
  if (!("pos_fdr_cutoff" in session_state)) session_state["pos_fdr_cutoff"] = 0.5;
  if (!("filtered_target_csv" in session_state)) session_state["filtered_target_csv"] = null;

  if (session_state["Target_scores"] && session_state["Decoy_scores"]) {
    if (run_fdr_button_clicked) {
      const correlations = session_state["no_correlations"];
      if (correlations >= session_state.max_corr && !session_state.is_restricted_mode) {
        st.error(`❌ Too many correlations to compute in this environment (≥ ${session_state.max_corr}). Please clone or download the app and run it locally. This helps avoid memory crashes in the cloud environment.`);
        st.stop();
      }

      session_state["run_fdr_clicked"] = true;

      const target_scores = session_state["Target_scores"];
      const decoy_scores = session_state["Decoy_scores"];

      const overall_fdr_table = calculate_fdr(target_scores, decoy_scores, [-1, 1], 0.001);
      const [fig_fdr, fig_histogram] = plot_fdr_figures(overall_fdr_table, target_scores, decoy_scores);

      session_state["fig_histogram"] = fig_histogram;
      session_state["fig_fdr"] = fig_fdr;
    }
  } else {
    st.warning("Please run correlation analysis to continue this step.");
  }

  if (
    session_state["run_fdr_clicked"]
    && ((session_state["no_correlations"] || 0) < session_state.max_corr || !session_state.is_restricted_mode)
  ) {
    st.plotly_chart(session_state["fig_histogram"]);
    st.plotly_chart(session_state["fig_fdr"]);

    const melted_target = session_state["Target_scores"];

    if (method === "distance_corr") {
      st.info(
        "Distance correlation scores are non-negative. Use the positive cutoff to keep stronger associations; " +
        "the negative cutoff is not relevant for this method."
      );
    } else {
      st.write("Select the positive and negative cutoffs for the correlation scores based on your FDR-curve");
    }

    const [input_col1, input_col2] = st.columns(2);

    within(input_col1, () => {
      session_state["neg_fdr_cutoff"] = st.number_input("Enter Negative FDR Cutoff (e.g., -0.5):", {
        value: session_state["neg_fdr_cutoff"] ?? -0.5,
        min_value: -1.0,
        max_value: 0.0,
        step: 0.05,
        key: "neg_fdr_cutoff",
      });
    });

    within(input_col2, () => {
      session_state["pos_fdr_cutoff"] = st.number_input("Enter Positive FDR Cutoff (e.g., 0.5):", {
        value: session_state["pos_fdr_cutoff"] ?? 0.5,
        min_value: 0.0,
        max_value: 1.0,
        step: 0.05,
        key: "pos_fdr_cutoff",
      });
    });

    const estimate = melted_target.col("Estimate");
    const filtered_target = melted_target.filter(Array.from(estimate,
      (e) => e <= session_state["neg_fdr_cutoff"] || e >= session_state["pos_fdr_cutoff"]));

    session_state["filtered_target"] = filtered_target;
    session_state["filtered_target_csv"] = () => filtered_target.to_csv({ index: false });

    if (session_state["filtered_target"] !== null) {
      st.markdown("#### Filtered Correlation Scores Based on FDR Cutoffs");

      display_correlation_message(melted_target.shape[0], filtered_target.shape[0]);
      st.write("");
      if (session_state["filtered_target_csv"] !== null) {
        const [, csv_col, graphml_col] = st.columns([1, 1, 1, 1]);

        within(csv_col, () => {
          st.download_button("Download Results as CSV", session_state["filtered_target_csv"], {
            file_name: "filtered_correlations_results.csv",
            mime: "text/csv",
          });
        });

        within(graphml_col, () => {
          if ("node_table" in session_state) {
            const node_table = session_state["node_table"];
            st.download_button("Download GraphML", () => {
              const graphml_data = generate_graphml_download_data(node_table, filtered_target);
              if (!graphml_data) alert("❌ Failed to generate GraphML.");
              return graphml_data || "";
            }, {
              file_name: "correlation_network.graphml",
              mime: "application/graphml+xml",
            });
          } else {
            st.error("❌ Node table not found in session state. Please run the correlation analysis first.");
          }
        });
      }
    }
  } else if (
    session_state["run_fdr_clicked"]
    && (session_state["no_correlations"] || 0) >= session_state.max_corr
    && session_state.is_restricted_mode
  ) {
    st.error(`❌ As correlations exceed ${session_state.max_corr}, no correlations were computed for this level. 💡 Please clone or download the app and run it locally. This helps avoid memory crashes in the cloud environment.`);
    st.stop();
  }

  const reset_fdr_clicked = st.button("Reset FDR Analysis", { key: "reset_fdr", kind: RESET_BUTTON });

  if (session_state["run_fdr_clicked"] && reset_fdr_clicked) {
    session_state["run_fdr_clicked"] = false;
    session_state["neg_fdr_cutoff"] = -0.5;
    session_state["pos_fdr_cutoff"] = 0.5;
    session_state["filtered_target"] = null;
    session_state["filtered_target_csv"] = null;
    st.rerun();
  }
}
