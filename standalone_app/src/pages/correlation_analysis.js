// ===========================================================================
// pages/2_Correlation_Analysis.py
//
// The Streamlit page splits some parts into @st.fragment functions, which
// rerun on their own when one of their widgets changes. Here every change
// reruns the whole page, which ends in the same state.
// ===========================================================================

async function page_correlation_analysis() {
  page_setup();
  initialize_app();

  session_state["max_corr"] = get_max_correlation_limit();

  // ########################################################################

  hierarchical_binning_section();
  binned_transformation_section();

  st.write("## Correlation Estimate & Feature Filtering");
  // ###################################################################################

  if (
    !("metabolome_ft_unfiltered_for_correlation" in session_state)
    && session_state["metabolome_ft"] instanceof DataFrame
    && !session_state["metabolome_ft"].empty
  ) {
    session_state["metabolome_ft_unfiltered_for_correlation"] = session_state["metabolome_ft"].copy();
  }

  if ("metabolome_ft_unfiltered_for_correlation" in session_state) {
    if (st.button("Reset Metabolite Feature Filtering", { key: "reset_metabolite_feature_filtering" })) {
      session_state["metabolome_ft"] = session_state["metabolome_ft_unfiltered_for_correlation"].copy();
      session_state["filter_metabolome_intensity"] = false;
      session_state["filter_metabolome_variance"] = false;

      for (const key of [
        "metabolome_ft_filter_below",
        "metabolome_ft_filter_above",
        "metabolome_ft_filter_threshold_below",
        "metabolome_ft_filter_threshold_above",
        "metabolome_ft_var_variance_min",
        "metabolome_ft_var_variance_max",
      ]) {
        delete session_state[key];
      }

      clear_correlation_outputs();
      st.rerun();
    }
  }

  correlation_estimate_and_filtering();

  target_decoy_generation_section();

  // ####### Run Correlation Analysis -------------------------------------------------------
  st.markdown("<br>", { unsafe_allow_html: true });
  session_state["method"] = st.radio(
    "Choose correlation method",
    [
      "pearson",
      "spearman",
      "sparcc",
      "distance_corr",
      "joint_rpca",
    ],
    {
      format_func: (x) => ({
        "pearson": "Pearson (linear relationship)",
        "spearman": "Spearman (monotonic relationship)",
        "sparcc": "SparCC (compositional correlation)",
        "distance_corr": "Distance correlation (non-linear relationships)",
        "joint_rpca": "Joint-RPCA (loading-space associations)",
      })[x],
      help: `
    Pearson: Measures linear correlation. Assumes normal distribution..

    Spearman: Rank-based correlation for monotonic relationships.

    SparCC: Designed for compositional microbiome data.

    Distance correlation: Detects non-linear dependencies between variables.

    Joint-RPCA: Exploratory loading-space associations from joint multi-omics ordination.

    `,
      horizontal: false,
      on_change: clear_processing,
    },
  );

  const allowed_methods = ["pearson", "spearman", "sparcc", "distance_corr", "joint_rpca"];
  const method = session_state["method"];
  let sparcc_blocked = false;
  let sparcc_size = null;

  if (!("last_method" in session_state)) session_state["last_method"] = method;

  if (session_state["last_method"] !== method) {
    session_state["target_results"] = null;
    session_state["decoy_results"] = null;
    session_state["Target_scores"] = null;
    session_state["Decoy_scores"] = null;
    session_state["last_method"] = method;
  }

  if (method === "sparcc") {
    st.warning(
      "SparCC is intended for **compositional datasets**, such as microbiome count or relative-abundance tables. " +
      "It estimates correlations while accounting for the constant-sum/compositional structure of the data. " +
      "It is not recommended for general metabolomics or proteomics intensity tables unless those data have been " +
      "processed into an appropriate compositional representation."
    );

    const sparcc_iter = st.number_input("SparCC iterations", {
      min_value: 1,
      max_value: 5,
      value: 1,
      step: 1,
      key: "sparcc_iter",
      help: "Higher iterations repeat the SparCC estimation and can improve stability, but runtime increases with each iteration.",
    });

    if ("metabolome_ft" in session_state && "target_omics" in session_state) {
      sparcc_size = assess_sparcc_run_size(
        session_state["metabolome_ft"],
        session_state["target_omics"],
        session_state.is_restricted_mode,
        sparcc_iter,
      );

      if (sparcc_size["blocked"]) {
        sparcc_blocked = true;
        st.error(
          "SparCC is disabled for this dataset in the web app because the combined feature count is too large.\n\n" +
          `- SparCC memory risk: **${sparcc_size["risk"]}**\n` +
          `- Combined features: **${fmt_int(sparcc_size["total_features"])}**\n` +
          `- Iterations selected: **${sparcc_iter}**\n` +
          `- Web app limit: **${fmt_int(sparcc_size["restricted_limit"])} combined features**\n` +
          `- Available memory in this environment: **${fmt_f(sparcc_size["available_memory_gb"], 2)} GB**\n\n` +
          "SparCC can use many times more memory than the base matrix size during processing. " +
          "Please reduce the number of features or run the app locally."
        );
      } else if (sparcc_size["warn"] || sparcc_size["risk"] !== "Low") {
        st.warning(
          "This SparCC run may use substantial memory and could fail on machines with limited RAM.\n\n" +
          `- SparCC memory risk: **${sparcc_size["risk"]}**\n` +
          `- Combined features: **${fmt_int(sparcc_size["total_features"])}**\n` +
          `- Iterations selected: **${sparcc_iter}**\n` +
          `- Local warning threshold: **${fmt_int(sparcc_size["local_warning_limit"])} combined features**\n` +
          `- Available memory in this environment: **${fmt_f(sparcc_size["available_memory_gb"], 2)} GB**\n\n` +
          "SparCC can use many times more memory than the base matrix size during processing. " +
          "Consider reducing iterations or filtering features before running SparCC."
        );
      }
    }

    if (sparcc_size !== null) {
      st.info(
        `SparCC iterations selected: **${sparcc_iter}**. ` +
        "More iterations can make the SparCC estimate more stable, but they also make the run slower. " +
        "If the app becomes slow or fails, try reducing the number of iterations or filtering features first."
      );
    }
  }

  if (method === "joint_rpca") {
    // Joint-RPCA needs Gemelli (Python), so it is always disabled here,
    // as in the native Windows installation (CORROMICS_GEMELLI_BACKEND=disabled).
    st.warning(JOINT_RPCA_DISABLED_MESSAGE);
    st.stop();
  }

  if (!allowed_methods.includes(method)) {
    st.info(`⚠️ **${method}** correlation is not implemented yet. `);
  }

  // Custom-Styled "Run Correlation Analysis" Button
  const run_corr_clicked = st.button("Run Correlation Analysis", {
    key: "run_correlation",
    kind: RUN_BUTTON,
    disabled: (session_state["no_correlations"] || 0) >= session_state.max_corr
      || !allowed_methods.includes(method)
      || sparcc_blocked,
  });

  // Perform Correlation Analysis Logic
  if (["target_dataframe", "decoy_dataframe", "metabolome_ft", "binned_omics_table", "target_omics", "decoy_omics"]
    .every((key) => key in session_state)) {

    // Estimate total number of correlations
    const correlations = session_state["no_correlations"];

    if (run_corr_clicked && ["pearson", "spearman"].includes(method)) {
      session_state["processing"] = true;
      session_state["processing_method"] = session_state["method"];

      if (!session_state.is_restricted_mode && correlations >= 10_000_000) {
        st.error(
          "❌ Too many correlations to compute in this environment — more than **10 million**.\n\n" +
          "This could crash your local memory and force you to quit other apps.💡 Please reduce the number of features or samples to perform a meaningful analysis and avoid memory overload."
        );
      } else if (session_state.is_restricted_mode && correlations >= 1_000_000) {
        st.error(`❌ Too many correlations to compute in this environment (≥ ${session_state.max_corr}). Please clone the app and run it locally. This helps avoid memory crashes in the cloud environment.`);
        st.stop();
      } else {
        session_state["processing"] = true; // Set processing flag

        // Placeholders for live progress
        const status_text = st.empty();
        const progress_bar = st.progress(0.0);

        const method_label = method === "pearson" ? "Pearson" : "Spearman";
        const target_progress_cb = make_done_total_progress_callback(
          status_text,
          progress_bar,
          0.0,
          0.5,
          `Running ${method_label} correlation on target`,
        );
        const decoy_progress_cb = make_done_total_progress_callback(
          status_text,
          progress_bar,
          0.5,
          1.0,
          `Running ${method_label} correlation on decoy`,
        );

        const spinner = st.spinner("Calculating correlations...");
        try {
          session_state["target_results"] = await calculate_correlations_parallel(
            session_state["target_dataframe"],
            session_state["metabolome_ft"],
            session_state["target_omics"],
            4,
            target_progress_cb,
          );
          progress_bar.progress(0.5);
          status_text.info(`Target ${method_label} correlation completed. Starting decoy...`);

          session_state["decoy_results"] = await calculate_correlations_parallel(
            session_state["decoy_dataframe"],
            session_state["metabolome_ft"],
            session_state["decoy_omics"],
            4,
            decoy_progress_cb,
          );
          update_method_progress(
            status_text,
            progress_bar,
            `Running ${method_label} correlation on decoy`,
            1.0,
            0,
            0.5,
            1.0,
          );
        } finally {
          spinner.remove();
        }

        session_state["processing"] = false; // Reset flag when done
        st.success("✅ Correlation analysis completed!");
      }
    } else if (run_corr_clicked && method === "sparcc") {
      session_state["processing"] = true;
      session_state["processing_method"] = session_state["method"];

      try {
        const metabolome_ft = session_state["metabolome_ft"].copy();
        const target_omics = session_state["target_omics"].copy();
        const iter_num = session_state["sparcc_iter"] ?? 1;

        sparcc_size = assess_sparcc_run_size(
          metabolome_ft,
          target_omics,
          session_state.is_restricted_mode,
          iter_num,
        );
        if (sparcc_size["blocked"]) {
          session_state["processing"] = false;
          st.error(
            "SparCC is disabled for this dataset in the web app because the combined feature count is too large. " +
            `The web app limit is ${fmt_int(sparcc_size["restricted_limit"])} combined features. ` +
            "Please reduce the number of features or run the app locally."
          );
          st.stop();
        }

        // --- UI placeholders for live progress ---
        const status_text = st.empty();
        const progress_bar = st.progress(0.0);

        status_text.info("Preparing SparCC analysis...");

        const estimate_sparcc_seconds = (n_features, iter_num) => Math.max(10, (n_features / 1000) ** 2 * iter_num * 3);

        const target_n_features = metabolome_ft.shape[0] + target_omics.shape[0];
        const target_estimated_seconds = estimate_sparcc_seconds(target_n_features, iter_num);

        // --- TARGET ---
        const target_progress_cb = make_estimated_progress_callback(
          status_text,
          progress_bar,
          0.0,
          1.0,
          "Running SparCC on target",
        );
        const [corr_target, target_results, common_samples_target] = await run_sparcc_for_omics_pair({
          metabolome_ft,
          omics_ft: target_omics,
          sparcc_script_path: get_sparcc_script_path(),
          iter_num,
          progress_callback: target_progress_cb,
          estimated_seconds: target_estimated_seconds,
        });

        update_method_progress(
          status_text,
          progress_bar,
          "Running SparCC on target",
          1.0,
          0,
          0.0,
          1.0,
        );

        session_state["corr_target"] = corr_target;
        session_state["target_results"] = target_results;
        session_state["corr_decoy"] = null;
        session_state["decoy_results"] = {};

        st.success("✅ SparCC analysis completed! (P-values/R2 are placeholders)");
      } catch (e) {
        if (is_script_control(e)) throw e;
        st.error(`❌ SparCC failed: ${e.message}`);
        session_state["processing"] = false;
        st.stop();
      }

      session_state["processing"] = false;
    } else if (run_corr_clicked && method === "distance_corr") {
      session_state["processing"] = true;
      session_state["processing_method"] = session_state["method"];

      try {
        const spinner = st.spinner("Running distance correlation...");
        try {
          const metabolome_ft = session_state["metabolome_ft"].copy();
          const target_omics = session_state["target_omics"].copy();
          const decoy_omics = session_state["decoy_omics"].copy();

          // --- UI placeholders for live progress ---
          const status_text = st.empty();
          const progress_bar = st.progress(0.0);

          status_text.info("Preparing distance correlation analysis...");

          // --- TARGET ---
          const target_progress_cb = make_timed_done_total_progress_callback(
            status_text,
            progress_bar,
            0.0,
            0.5,
            "Running distance correlation on target",
          );
          const [target_results, common_samples_target] = await run_distance_correlation({
            metabolome_ft,
            omics_ft: target_omics,
            progress_callback: target_progress_cb,
          });

          progress_bar.progress(0.5);
          status_text.info("Target distance correlation completed. Starting decoy...");

          // --- DECOY ---
          const decoy_progress_cb = make_timed_done_total_progress_callback(
            status_text,
            progress_bar,
            0.5,
            1.0,
            "Running distance correlation on decoy",
          );
          const [decoy_results, common_samples_decoy] = await run_distance_correlation({
            metabolome_ft,
            omics_ft: decoy_omics,
            progress_callback: decoy_progress_cb,
          });

          progress_bar.progress(1.0);
          update_method_progress(
            status_text,
            progress_bar,
            "Running distance correlation on decoy",
            1.0,
            0,
            0.5,
            1.0,
          );

          st.success("✅ Distance correlation analysis completed!");

          st.expander("ℹ️ Distance correlation: interpretation & notes", { expanded: false }).markdown(`
                #### 📊 What does distance correlation measure?
                - The **Estimate** column represents the strength of association between features
                - Values range from **0 (no association)** to **1 (strong association)**
                - Captures **linear and nonlinear relationships**

                #### 💡 When should you use distance correlation?
                - To detect **non-linear relationships**
                - When Pearson/Spearman may miss dependencies
                - For **general association discovery**, not directional interpretation

                #### ⚠️ No direction (positive / negative)
                - All values are **non-negative**
                - Distance correlation does **not distinguish** whether a relationship is increasing or decreasing
                - A high score indicates **strong dependence**, but not direction

                #### 🧪 About P-value and R2
                - **P-value** and **R2** are included as placeholders for consistency across methods
                - Distance correlation does **not inherently produce these statistics**. These values are set to **NaN**
                - Interpretation should be based on the **Estimate** column

                #### 🎯 Interpretation with FDR (target–decoy)
                - FDR filtering retains **high-confidence associations**
                - Only higher values appear after filtering, but they still represent **strength of association**, not direction
                `);

          session_state["target_results"] = target_results;
          session_state["decoy_results"] = decoy_results;
          session_state["common_samples_target"] = common_samples_target;
          session_state["common_samples_decoy"] = common_samples_decoy;
          session_state["processing"] = false;
        } finally {
          spinner.remove();
        }
      } catch (e) {
        if (is_script_control(e)) throw e;
        session_state["processing"] = false;
        st.error(`Distance correlation failed: ${e.message}`);
      }
    }
    // (method == "joint_rpca" never gets here: the page stopped above.)
  } else {
    st.warning("⚠️ Please input the data first to continue the analysis.");
  }

  // Show a processing message if the analysis is running

  if (
    session_state["processing"]
    && session_state["processing_method"] === session_state["method"]
  ) {
    st.warning("⏳ Correlation analysis running… Please wait.");
  }

  // Check if correlation results are available before processing
  let melted_target = null;
  let melted_decoy = null;

  if (session_state["target_results"] != null && session_state["decoy_results"] != null) {
    if (["pearson", "spearman", "sparcc"].includes(method)) {
      melted_target = melt_correlation_results(session_state["target_results"], method);
      melted_decoy = melt_correlation_results(session_state["decoy_results"], method);
    } else if (["distance_corr", "joint_rpca"].includes(method)) {
      if (session_state["target_results"] instanceof DataFrame && session_state["decoy_results"] instanceof DataFrame) {
        melted_target = session_state["target_results"].copy();
        melted_decoy = session_state["decoy_results"].copy();
      }
    } else {
      st.warning(`No melting/display handler defined yet for method: ${method}`);
      melted_target = null;
      melted_decoy = null;
    }

    if (melted_target !== null && melted_decoy !== null) {
      session_state["Target_scores"] = melted_target;
      session_state["Decoy_scores"] = melted_decoy;

      const df_target_size = estimate_df_size(melted_target);
      const df_decoy_size = estimate_df_size(melted_decoy);
      const has_decoy_results = melted_decoy instanceof DataFrame && !melted_decoy.empty;
      const has_decoy_downloads = (
        !["sparcc", "joint_rpca"].includes(method)
        && has_graphml_edge_columns(melted_decoy)
      );

      // The CSV text is made when a download button is clicked.
      const target_csv_data = () => convert_df_to_csv(melted_target);
      const decoy_csv_data = has_decoy_downloads ? () => convert_df_to_csv(melted_decoy) : null;

      let corr_c1 = null, corr_c2 = null;

      // Display or provide download option based on size
      if (df_target_size <= 200) {
        within(st.expander(`Correlation Scores of Target Dataframe ${fmt_shape(melted_target)}`), () => {
          st.dataframe(melted_target);
          const [target_download_col1, target_download_col2] = st.columns(2);
          within(target_download_col1, () => {
            st.download_button("Download Target DataFrame as CSV", target_csv_data, {
              file_name: "target_correlation_results.csv",
              mime: "text/csv",
            });
          });
          within(target_download_col2, () => {
            render_correlation_graphml_download(
              session_state["node_table"],
              melted_target,
              method,
              "target_correlation_network.graphml",
              "target_graphml_unfiltered",
            );
          });
        });
      } else {
        st.warning(`⚠️ The correlation dataframes are too large to display (**${fmt_f(df_target_size, 1)} MB**). Download them instead.`);

        [corr_c1, corr_c2] = st.columns(2);
        within(corr_c1, () => {
          st.download_button("Download Target Correlation Results (CSV)", target_csv_data, {
            file_name: "target_correlation_results.csv",
            mime: "text/csv",
          });
          render_correlation_graphml_download(
            session_state["node_table"],
            melted_target,
            method,
            "target_correlation_network.graphml",
            "target_graphml_unfiltered_large",
          );
        });
      }

      if (has_decoy_results && df_decoy_size <= 200) {
        within(st.expander(`Correlation Scores of Decoy Dataframe ${fmt_shape(melted_decoy)}`), () => {
          st.dataframe(melted_decoy);
          if (has_decoy_downloads) {
            const [decoy_download_col1, decoy_download_col2] = st.columns(2);
            within(decoy_download_col1, () => {
              st.download_button("Download Decoy Correlation Results (CSV)", decoy_csv_data, {
                file_name: "decoy_correlation_results.csv",
                mime: "text/csv",
              });
            });
            within(decoy_download_col2, () => {
              render_correlation_graphml_download(
                session_state["node_table"],
                melted_decoy,
                method,
                "decoy_correlation_network.graphml",
                "decoy_graphml_unfiltered",
              );
            });
          }
        });
      } else if (has_decoy_results) {
        if (corr_c1 === null) { // use same row if available
          [corr_c1, corr_c2] = st.columns(2);
        }
        within(corr_c2, () => {
          if (has_decoy_downloads) {
            st.download_button("Download Decoy Correlation Results (CSV)", decoy_csv_data, {
              file_name: "decoy_correlation_results.csv",
              mime: "text/csv",
            });
            render_correlation_graphml_download(
              session_state["node_table"],
              melted_decoy,
              method,
              "decoy_correlation_network.graphml",
              "decoy_graphml_unfiltered_large",
            );
          }
        });
      }
    }
  }

  // Add space before FDR analysis
  st.divider();
  false_discovery_rate_section(method);

  if (
    session_state["Target_scores"] instanceof DataFrame
    && !session_state["Target_scores"].empty
  ) {
    st.divider();
    association_heatmap_section(session_state["Target_scores"], method);
  }
}

const JOINT_RPCA_DISABLED_MESSAGE =
  "joint-RPCA is disabled in the standalone HTML app (as in the native Windows installation). " +
  "To use joint-RPCA, run Corromics from WSL/Linux with Gemelli installed.";

/** st.stop(), st.rerun() and a newer run are not errors of the analysis: let them through. */
function is_script_control(err) {
  return err instanceof StopRun || err instanceof RerunRequest || err instanceof Cancelled;
}

// ---------------------------------------------------------------------------
// Sections of the page (fragments in the Streamlit app)
// ---------------------------------------------------------------------------

/** Render a cheap preview by default; full tables can be large on Docker/GNPS. */
function render_dataframe_preview(df, label, key, preview_rows = 10) {
  st.caption(`${fmt_int(df.shape[0])} rows x ${fmt_int(df.shape[1])} columns`);
  if (st.checkbox("Show full table", { key: `${key}_show_full` })) {
    st.dataframe(df, { use_container_width: true });
  } else {
    st.dataframe(df.head(preview_rows), { use_container_width: true });
    if (df.shape[0] > preview_rows) {
      st.caption(`Showing first ${fmt_int(preview_rows)} rows of ${label}.`);
    }
  }
}

function hierarchical_binning_section() {
  st.markdown("## Hierarchical Binning (Second Omics Dataset)");

  if (session_state["rearranged_omics_table"] instanceof DataFrame && !session_state["rearranged_omics_table"].empty) {
    const omics_rearranged = session_state["rearranged_omics_table"];
    let binned_by_level, selected_level;

    if (session_state["has_taxonomic_info"] === "Yes" && session_state["taxonomic_order"] && session_state["taxonomic_order"].length) {
      const taxa_order = session_state["taxonomic_order"];

      st.warning(
        "⚠️ By default, the data is binned at the **highest available hierarchical level**." +
        " This occurs automatically when the page first loads. Please review the selected level below and change it if needed."
      );

      // Allow the user to select the taxonomic level from the available options
      selected_level = st.selectbox("Select a taxonomic level to bin the data:", taxa_order);

      // Perform binning based on the selected level
      binned_by_level = bin_by_taxonomic_level(omics_rearranged, selected_level);
    } else if (!(session_state["taxonomic_order"] && session_state["taxonomic_order"].length) || session_state["has_taxonomic_info"] === "No") {
      st.warning("No taxonomic order available for binning. The index column was used as the binning level.");
      // Drop rows and cols where all values are NaN
      const omics_numeric = omics_rearranged.select_dtypes_number();
      selected_level = omics_numeric.index_name || "Index";

      // Allow the user to select the taxonomic level from the available options
      binned_by_level = bin_by_flat_id(omics_numeric);
    } else {
      st.warning("❗ Could not determine binning strategy. Please check your inputs.");
      binned_by_level = null;
      selected_level = null;
    }

    if (binned_by_level !== null) {
      session_state["binned_by_level"] = binned_by_level;
      session_state["selected_binned_level"] = selected_level;

      within(st.expander(`Binned Data at Level: ${selected_level}, Original Dimension: ${fmt_shape(binned_by_level)}`), () => {
        render_dataframe_preview(
          binned_by_level,
          "binned data",
          "binned_original",
        );
        st.info(
          "👉 Scroll to the far right of the table to see the **Overall_sum** column. " +
          "This represents the total abundance or count for each row and can be used with the filter options below to refine your data."
        );
      });
    }
  } else {
    st.warning("Please upload the data in the first page to continue the analysis here");
  }
}

function binned_transformation_section() {
  if (!("binned_by_level" in session_state)) return;

  const binned_by_level = session_state["binned_by_level"];
  const selected_level = session_state["selected_binned_level"] ?? "Index";

  st.markdown("#### Filter Binned Data by intensity");
  st.info(
    "Filtering the data by intensity allows users to reduce the number of features included in the correlation analysis, " +
    "which can **substantially affect both the number of computed correlations and the overall runtime**. " +
    "By default, features with an **Overall Sum of 0** are excluded, as they result in NA values.\n\n" +
    "The filtering is optional and intended solely for computational or exploratory purposes. " +
    "**No assumptions are made about the biological relevance of features excluded through these filters.**"
  );

  let [binned_level_filtered, exclude_cols] = filter_by_overall_sum(binned_by_level, null, "table2_");
  st.warning(
    `Binned Data (at Level: ${selected_level}): ${binned_by_level.shape[0]} → ${binned_level_filtered.shape[0]} after filtering`
  );

  let method_used;
  [binned_level_filtered, method_used] = apply_transformation(
    binned_level_filtered,
    ["feature_ID"],
    "binned",
  );

  // Recalculate 'Overall_Sum' after transformations
  const numeric_cols = binned_level_filtered.columns.filter((col) => !exclude_cols.includes(col));
  binned_level_filtered = binned_level_filtered.with_column(
    "Overall_sum",
    binned_level_filtered.row_sums(numeric_cols),
    sum_dtype(binned_level_filtered, numeric_cols),
  );

  session_state["binned_omics_table"] = binned_level_filtered;

  // Display the binned table
  within(st.expander(`Binned Data at Level: ${selected_level}, Filtered Dimension: ${fmt_shape(binned_level_filtered)}`), () => {
    render_dataframe_preview(
      binned_level_filtered,
      "filtered binned data",
      "binned_filtered",
    );
  });
}

/**
 * In the Streamlit app this fragment filters st.session_state['metabolome_ft']
 * and stores the result back, so each rerun of the fragment starts from the
 * previous result. Here the whole page reruns on every change, so the filters
 * start from the unfiltered table each time (the same final table), and the
 * correlation estimate at the top is filled in after filtering.
 */
function correlation_estimate_and_filtering() {
  if ("metabolome_ft" in session_state && "binned_omics_table" in session_state) {
    const met_ft = session_state["metabolome_ft_unfiltered_for_correlation"] || session_state["metabolome_ft"];
    let gen_ft = session_state["binned_omics_table"];
    gen_ft = gen_ft.filter(gen_ft.index.map((_, i) => !gen_ft.columns.every((c) => gen_ft.data[c][i] === 0)));

    // Placeholder for the estimate box (filled in below, once the filters are applied)
    const estimate_box = st.container();
    st.write("");

    corromics_feature_filtering_info();
    st.write("");

    let met_ft_filtered = met_ft.copy();
    let numeric_cols_filtered = met_ft_filtered.columns.filter((c) => met_ft_filtered.is_numeric(c));
    numeric_cols_filtered = numeric_cols_filtered.filter((col) => !["Overall_sum", "Variance"].includes(col));
    met_ft_filtered = met_ft_filtered.with_column("Overall_sum",
      met_ft_filtered.row_sums(numeric_cols_filtered), sum_dtype(met_ft_filtered, numeric_cols_filtered));

    within(st.expander(`Metabolite Data: ${met_ft_filtered.shape[0]} features`), () => {
      render_dataframe_preview(
        met_ft_filtered,
        "metabolite data",
        "metabolite_unfiltered",
      );
      st.info(
        "👉 Scroll to the far right of the table to see the **Overall_sum** column. " +
        "This represents the total sum for each row and can be used with the filter options."
      );
    });

    // ---------------- INTENSITY FILTER ----------------
    if (st.checkbox("Filter features based on overall intensity (sum across samples)", {
      value: false,
      key: "filter_metabolome_intensity",
      on_change: clear_processing,
    })) {
      [met_ft_filtered] = filter_by_overall_sum(
        met_ft_filtered,
        null,
        "metabolome_ft_",
      );

      st.warning(`Metabolite features after intensity filtering: ${met_ft.shape[0]} → ${met_ft_filtered.shape[0]}`);
      session_state["metabolome_ft"] = met_ft_filtered;

      within(st.expander(`Filtered Data: ${met_ft_filtered.shape[0]} features`), () => {
        render_dataframe_preview(
          met_ft_filtered,
          "intensity-filtered metabolite data",
          "metabolite_intensity_filtered",
        );
      });
    }

    // ---------------- VARIANCE FILTER ----------------
    if (st.checkbox("Filter features based on variance across samples", {
      value: false,
      key: "filter_metabolome_variance",
      on_change: clear_processing,
    })) {
      numeric_cols_filtered = met_ft_filtered.columns.filter((c) => met_ft_filtered.is_numeric(c));

      numeric_cols_filtered = numeric_cols_filtered.filter((col) => !["Overall_sum", "Variance"].includes(col));

      const n_before_var = met_ft_filtered.shape[0];
      met_ft_filtered = met_ft_filtered.with_column("Variance", met_ft_filtered.row_var(numeric_cols_filtered), "float");

      within(st.expander(`Metabolite Data with variance column: ${met_ft_filtered.shape[0]} features`), () => {
        render_dataframe_preview(
          met_ft_filtered,
          "metabolite variance data",
          "metabolite_variance_preview",
        );
      });

      [met_ft_filtered] = filter_by_variance(
        met_ft_filtered,
        null,
        "metabolome_ft_var_",
      );

      st.warning(`Metabolite features after variance filtering: ${n_before_var} → ${met_ft_filtered.shape[0]}`);

      within(st.expander(`Filtered Metabolite Data: ${met_ft_filtered.shape[0]} features`), () => {
        render_dataframe_preview(
          met_ft_filtered,
          "variance-filtered metabolite data",
          "metabolite_variance_filtered",
        );
      });
    }

    // cleanup
    met_ft_filtered = met_ft_filtered.drop(["Overall_sum", "Variance"]);
    session_state["metabolome_ft"] = met_ft_filtered;

    within(estimate_box, () => {
      session_state["no_correlations"] = estimate_run_time(met_ft_filtered, gen_ft);
      warn_large_correlation_run(
        session_state["no_correlations"],
        met_ft_filtered.shape[0],
        gen_ft.shape[0],
      );
    });
  } else {
    st.warning("Please input the data in the first page to continue the analysis here");
  }
}

function target_decoy_generation_section() {
  if (st.button("Refresh Target/Decoy Dataframes", { key: "refresh_target_decoy" })) {
    clear_correlation_outputs();
    st.rerun();
  }

  st.write("## Target vs Decoy Dataframe");
  if ("metabolome_ft" in session_state && "binned_omics_table" in session_state) {
    const met_ft = session_state["metabolome_ft"];
    const gen_ft = session_state["binned_omics_table"];

    // Combine the DataFrames
    const target_df = combine_dataframes(met_ft, gen_ft);

    // Getting the node table as well
    let node_met = met_ft.copy();
    let node_gen = gen_ft.copy();

    node_met = node_met.with_column("Node_Info", new Array(node_met.shape[0]).fill("Omics_1"), "object");
    node_met = node_met.with_column("Original_index", [...node_met.index], "object");

    // index.str.extract(r'(^\d+)'): the leading digits (NaN, written "nan", if there are none)
    node_met = node_met._with({
      index: node_met.index.map((id) => { const m = /^\d+/.exec(id); return m ? m[0] : "nan"; }),
    });

    node_gen = node_gen.with_column("Node_Info", new Array(node_gen.shape[0]).fill("Omics_2"), "object");
    node_gen = node_gen.with_column("Original_index", [...node_gen.index], "object");

    const node_table = combine_dataframes(node_met, node_gen);
    session_state["node_table"] = node_table;

    // Decoy generation
    np_random.seed(42);

    const decoy_gen_df = generate_decoy(gen_ft);

    // Permute the values of genomics_ft
    // decoy_gen_df = gen_ft.apply(lambda x: np.random.permutation(x), axis=0)
    const decoy_df = combine_dataframes(met_ft, decoy_gen_df);

    session_state["target_omics"] = gen_ft;
    session_state["decoy_omics"] = decoy_gen_df;

    // Display the combined DataFrame in Streamlit
    within(st.expander(`Target Dataframe ${fmt_shape(target_df)}`), () => {
      render_dataframe_preview(target_df, "target dataframe", "target_dataframe");
    });

    within(st.expander(`Decoy Dataframe ${fmt_shape(decoy_df)}`), () => {
      render_dataframe_preview(decoy_df, "decoy dataframe", "decoy_dataframe");
    });

    session_state["target_dataframe"] = target_df;
    session_state["decoy_dataframe"] = decoy_df;
  } else {
    st.warning("Please input the data in the first page to continue the analysis here");
  }
}
