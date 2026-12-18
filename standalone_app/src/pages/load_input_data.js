// ===========================================================================
// pages/1_Load_Input_Data.py
// ===========================================================================

async function page_load_input_data() {
  page_setup();
  initialize_app();

  // Introduction Section
  st.markdown("## Please select your method for data input below.");

  // -------------------------------
  // Input Selection Section
  // -------------------------------
  const input_method = st.selectbox(
    "Select Input Method",
    [
      "Use Example Dataset",
      "Example Dataset – CorrOmics Manuscript",
      "Manual Input (Custom Data)",
      "FBMN-Stats Output (Metabolomics Table)",
      "MZmine Export (Metabolomics Table)",
    ],
    { index: 1, key: "input_method" },
  );

  // --- Initialize session_state keys if not present ---
  for (const key of ["md", "ft", "omics_ft", "last_input_method"]) {
    if (!(key in session_state)) session_state[key] = null;
  }

  // --- Detect change in input method ---
  if (session_state["last_input_method"] !== input_method) {
    // Clear all previous dataframes
    for (const key of ["md", "ft", "omics_ft", "input_dataset"]) session_state[key] = null;

    // Update the tracker
    session_state["last_input_method"] = input_method;
    st.rerun(); // Rerun to reset the UI
  }

  // ============================================================
  // 1. Example Dataset (special: loads all three)
  // ============================================================
  if (input_method === "Use Example Dataset") {
    if (session_state["md"] === null && session_state["ft"] === null && session_state["omics_ft"] === null) {
      await load_example(); // should fill md, ft, omics_ft
    }

    show_input_tables_in_tabs();
  } else if (input_method === "Example Dataset – CorrOmics Manuscript") {
    if (session_state["md"] === null && session_state["ft"] === null && session_state["omics_ft"] === null) {
      await load_corromics_example(); // should fill md, ft, omics_ft
    }

    show_input_tables_in_tabs();
  }

  // ==========================
  // All other input methods
  else {
    // ---- 1. Metadata + Other Omics (global for all non-example modes) ----
    st.markdown("#### Upload Metadata and Other Omics Tables");

    const [col1, col2] = st.columns(2);

    within(col1, () => {
      const md_file = st.file_uploader("Upload Metadata", {
        type: ["csv", "xlsx", "txt", "tsv"],
        key: "md_upload",
        help: "Metadata table should contain `filename` and `ATTRIBUTE_Corromics_filename` columns.",
      });
      if (md_file !== null) session_state["md"] = load_md(md_file);
    });

    within(col2, () => {
      const omics_ft_file = st.file_uploader("Upload Other Omics Feature Table", {
        type: ["csv", "xlsx", "txt", "tsv"],
        key: "omics_upload",
        help: "Quantification table from ASV sequencing / proteomics / other omics. " +
          "The **first column** will be treated as the feature identifier, " +
          "renamed to `feature_ID`, and used as the index.",
      });
      if (omics_ft_file !== null) session_state["omics_ft"] = load_omics_ft(omics_ft_file);
    });

    // ---- 2. Metabolomics feature table (depends on input_method) ----
    st.markdown("#### Metabolomics Feature Table");

    // Manual Input
    if (input_method === "Manual Input (Custom Data)") {
      const ft_file = st.file_uploader("Upload Metabolomics Feature Table", {
        type: ["csv", "xlsx", "txt", "tsv"],
        key: "ft_upload",
        help: "The app will assume features as rows " +
          "and samples as columns after loading/processing.",
      });
      if (ft_file !== null) session_state["ft"] = load_ft(ft_file);
    }

    // FBMN-Stats Output
    else if (input_method === "FBMN-Stats Output (Metabolomics Table)") {
      const ft_file = st.file_uploader("Upload FBMN-Stats Feature Table", {
        type: ["csv", "xlsx", "txt", "tsv"],
        key: "ft_stats_upload",
        help: "Feature table exported from the FBMN-Stats app. " +
          "Expected format: samples as rows, features as columns; " +
          "feature names like `ID_mz_RT` or `ID_mz_RT&name`.",
      });
      if (ft_file !== null) {
        const raw_ft = open_stats_ft(ft_file);
        if (!raw_ft.empty && session_state["md"] != null) {
          session_state["ft"] = load_ft_from_statsapp(raw_ft, session_state["md"]);
        } else if (!raw_ft.empty && session_state["md"] == null) {
          st.warning("Please upload metadata first so sample names can be matched.");
        }
      }
    }

    // MZmine Export
    else if (input_method === "MZmine Export (Metabolomics Table)") {
      const ft_file = st.file_uploader("Upload MZmine Feature Table", {
        type: ["csv", "xlsx", "txt", "tsv"],
        key: "ft_mzmine_upload",
        help: "Feature table exported from MZmine. Expected format: features as rows, " +
          "samples as columns, with 'row ID', 'row m/z', and 'row retention time' " +
          "columns to construct a unique `feature_ID`.",
      });
      if (ft_file !== null) {
        const raw_ft = open_df(ft_file);
        if (!raw_ft.empty && session_state["md"] != null) {
          session_state["ft"] = load_ft_from_mzmine(raw_ft, session_state["md"]);
        } else if (!raw_ft.empty && session_state["md"] == null) {
          st.warning("Please upload metadata first so sample names can be matched.");
        }
      }
    }

    show_input_tables_in_tabs();
  }

  within(st.expander("🎯 **Why is feature prioritization important before correlation analysis?**", { expanded: true }), () => {
    st.info(`
    **Correlation analysis works best with a focused and meaningful feature set.**
    Using 1000s of metabolite features without prior filtering can introduce noise, increase computational time,
    and make results harder to interpret.

    **Before proceeding, consider the following:**
     - Remove blank/background features
     - Remove all-zero features
     - Remove features with constant or very low variance across samples (often not informative features). This can be done in the next page as well.
     - Prioritize biologically relevant or treatment-associated features. For upstream feature prioritization, you may use the [FBMN-STATS guide](https://fbmn-statsguide.gnps2.org/)

    💡 Common feature prioritization strategies used in the field:
     - **Statistical (univariate):** e.g., t-test, ANOVA to identify significantly changing features
     - **Unsupervised approaches:** e.g., PCA/PCoA to identify features driving sample separation
     - **Supervised methods:** e.g., PLS-DA or RF models to rank important features
     - **Network-based selection:** e.g., using FBMN to focus on connected molecular families rather than isolated features
     - **Annotation-driven:** prioritizing library-matched or structurally informative metabolites
     - **Class-based prioritization:** focusing on specific chemical classes (e.g., lipids, alkaloids, peptides) using tools like SIRIUS/ClassyFire
    `);
  });

  // =================Data Filtering==========================================
  st.markdown("## Data Filter");
  // Check if the data is available in the session state
  if (
    session_state["ft"] instanceof DataFrame && !session_state["ft"].empty &&
    session_state["md"] instanceof DataFrame && !session_state["md"].empty
  ) {
    const ft = session_state["ft"].copy();
    const md = session_state["md"].copy();

    // If data is available, proceed with cleanup and checks
    let cleaned_ft = clean_up_ft(ft);
    let cleaned_md = clean_up_md(md);

    // Check if ft column names and md row names are the same
    [cleaned_md, cleaned_ft] = check_columns(cleaned_md, cleaned_ft);

    st.markdown("### Metadata overview");
    const df = inside_levels(cleaned_md);
    st.dataframe(df);

    session_state["ft_for_analysis"] = cleaned_ft;
    session_state["md_for_analysis"] = cleaned_md;

    // ##############################################################################
    st.markdown("### Filter the Metabolomics Data");
    st.markdown("#### Filter by metadata");

    let final_ft, final_md;
    within(st.container(), () => {
      const [c1, c2] = st.columns(2);
      // Allow the user to select any column for further filtering
      const filter_column = c1.selectbox(
        "**Select the metadata column for filtering the metabolomics data**",
        session_state["md_for_analysis"].columns,
        { key: "filter_column" },
      );

      // Multi-select for categories in the selected column
      const md_values = session_state["md_for_analysis"];
      let filter_group = c2.multiselect(
        "**Select categories for filtering**",
        py_sorted(unique_values(Array.from(md_values.col(filter_column)).filter((v, i) => !md_values.is_missing(filter_column, i)))),
        { key: "filter_group" },
      );

      // Apply the filter if categories are selected
      if (filter_group.length) {
        filter_group = filter_group.map((g) => py_str(g)); // Convert the group to strings if needed for matching
        const column_dtype = cleaned_md.dtypes[filter_column];
        const mask = Array.from(cleaned_md.col(filter_column), (v) => filter_group.includes(py_str(v, column_dtype)));
        const filter_indices = cleaned_md.index.filter((_, i) => mask[i]);

        // Update the feature table and metadata based on additional filtering
        final_ft = cleaned_ft.select(filter_indices);
        final_md = cleaned_md.filter(mask);
      } else {
        st.info("ℹ️ No groups selected — continuing with the full dataset. You can filter by metadata using the options above.");
        final_ft = cleaned_ft.copy();
        final_md = cleaned_md.copy();
      }
    });

    // Drop fully empty rows and columns
    final_ft = final_ft.dropna_rows("all").dropna_cols("all");

    // Keep only numeric columns
    final_ft = final_ft.select_dtypes_number();

    within(st.expander(`Metabolomics feature table ${fmt_shape(final_ft)}`), () => {
      st.dataframe(final_ft);
    });

    within(st.expander(`Metadata ${fmt_shape(final_md)}`), () => {
      st.dataframe(final_md);
    });

    // Update session state with the final filtered tables
    session_state["metabolome_ft"] = final_ft;
    session_state["metabolome_md"] = final_md;
  }

  st.markdown("---");
  st.markdown("### Filter the Other Omics Data");

  // ------------------------------------------------------------------------------
  // ### Filter for the other omics Data
  if (
    session_state["omics_ft"] instanceof DataFrame && !session_state["omics_ft"].empty &&
    session_state["metabolome_md"] instanceof DataFrame && !session_state["metabolome_md"].empty
  ) {
    let omics_ft = session_state["omics_ft"].copy();
    const omics_md = session_state["metabolome_md"].copy();
    const metabolome_ft = session_state["metabolome_ft"].copy();

    let taxonomy_columns = [];

    // Create mapping from 'Corromics_filename' to 'filename'
    let metadata = omics_md.select(["ATTRIBUTE_Corromics_filename"]).dropna_rows("any");
    const name_dtype = metadata.dtypes["ATTRIBUTE_Corromics_filename"];
    metadata = metadata.with_column("ATTRIBUTE_Corromics_filename",
      Array.from(metadata.col("ATTRIBUTE_Corromics_filename"), (v) => canon_name(py_str(v, name_dtype))), "object");
    metadata = metadata._with({ index: metadata.index.map(canon_name) });

    const corromics_to_filename = new Map(metadata.col("ATTRIBUTE_Corromics_filename").map((name, i) => [name, metadata.index[i]]));

    // Rename columns in omics_df using that mapping
    omics_ft = omics_ft.copy();
    omics_ft = omics_ft.rename((c) => (c.toLowerCase() === "feature_id" ? c : canon_name(c)));
    const omics_ft_renamed = omics_ft.rename(corromics_to_filename);

    // Find shared columns (i.e., samples with both data)
    const metabolome_columns = new Set(metabolome_ft.columns);
    const renamed_columns = new Set(omics_ft_renamed.columns);
    const common_samples = new Set([...corromics_to_filename.values()]
      .filter((s) => metabolome_columns.has(s) && renamed_columns.has(s)));

    // Subset both DataFrames to only shared samples
    session_state["metabolome_ft"] = metabolome_ft.select(py_sorted(common_samples));
    session_state["metabolome_ft_unfiltered_for_correlation"] = session_state["metabolome_ft"].copy();
    omics_ft = omics_ft_renamed.copy();

    let valid_sample_columns = new Set(common_samples);
    session_state["valid_sample_columns"] = valid_sample_columns;

    taxonomy_columns = omics_ft.columns.filter((col) => !valid_sample_columns.has(col));

    taxonomy_columns = py_sorted(taxonomy_columns);

    // uncomment the following if you wanna see all the other columns in addition to taxa columns
    // relevant_columns = [
    //     col for col in omics_ft.columns
    //     if col in valid_sample_columns or col not in corromics_to_filename.keys()
    // ]

    // Subset omics_ft to only relevant columns (sample + metadata columns)
    const relevant_columns = [...taxonomy_columns];
    const omics_ft_subset = omics_ft.select(relevant_columns);
    const ordered_columns = order_taxonomic_columns(relevant_columns);

    // ##########-------------------------------------------------
    // Ask if the table contains taxonomic information

    const has_taxonomic_info = st.radio(
      "Does this quantification table contain any hierarchical or structured metadata (e.g., groupings like Class, Type)?",
      ["Yes", "No"],
      { index: 1 },
    );

    if (has_taxonomic_info === "Yes") {
      session_state["has_taxonomic_info"] = "Yes";
      // Allow user to arrange columns
      const taxonomic_order = st.multiselect(
        "Reorganize Columns by Hierarchical Levels and Exclude Unnecessary Columns",
        ordered_columns,
        {
          default: ordered_columns,
          help: "These are non-sample columns (e.g., taxonomy or metadata). " +
            "You can choose which ones to keep and arrange their order for display. " +
            "Unselected columns will be excluded from the table.",
        },
      );

      session_state["taxonomic_order"] = taxonomic_order;

      // Get all the sample columns other than the taxonomic columns
      // (Python iterates a set here, so the order is not fixed; we use sorted order)
      valid_sample_columns = session_state["valid_sample_columns"] || new Set();
      const sample_columns = py_sorted(valid_sample_columns).filter((col) => !taxonomic_order.includes(col));

      // ### Rearranged Omics Quant Table:
      let rearranged_table = omics_ft.select([...taxonomic_order, ...sample_columns]);

      // Drop rows where all values are None/NaN
      rearranged_table = rearranged_table.dropna_rows("all");
      rearranged_table = rearranged_table.dropna_cols("all");

      session_state["rearranged_omics_table"] = rearranged_table;

      st.markdown("#### Rearranged Omics Quant Table");
      st.write(
        `The table is rearranged with the first **${taxonomic_order.length}** columns based on the hierarchy selected by the user, ` +
        `followed by **${sample_columns.length}** sample columns. A total of **${rearranged_table.shape[0]}** unique features (rows) are included.`
      );

      // Show dimensions
      const [arranged_table_rows, arranged_table_cols] = session_state["rearranged_omics_table"].shape;
      st.caption(`**Dimension:** ${arranged_table_rows} rows × ${arranged_table_cols} columns`);
      st.dataframe(rearranged_table);

      // here last rows are full of None
      st.info(
        "Once you're satisfied with how the (proteomics/genomics) table looks, you can proceed to the next step: **Correlation Analysis**.\n\n" +
        "This rearranged table will be used for correlation with the metabolomics data. " +
        "The columns you selected and reordered based on the taxonomic or hierarchical structure will be used to **bin and group the data accordingly** during the correlation analysis.\n\n" +
        "To continue, click on **'Correlation Analysis'** from the menu on the left."
      );
    } else if (has_taxonomic_info === "No") {
      session_state["has_taxonomic_info"] = "No";

      // Step 1: Get sample columns from metabolomics data
      valid_sample_columns = session_state["metabolome_ft"].columns.map(String);

      // Step 2: Ensure omics_ft column names are strings
      omics_ft = omics_ft.rename(String);

      // Step 3: Identify numeric columns that match metabolome sample names
      const numeric_columns = omics_ft.columns.filter((c) => omics_ft.is_numeric(c));
      const matched_numeric_columns = numeric_columns.filter((col) => valid_sample_columns.includes(col));

      // Step 4: Identify dropped columns (either non-numeric or not in metabolomics table)
      const dropped_columns = omics_ft.columns.filter((col) => !matched_numeric_columns.includes(col));

      // Step 5: Notify and filter
      if (dropped_columns.length) {
        st.warning(
          `The following **${dropped_columns.length} columns**  were removed because they either contain non-numeric data ` +
          `or are not present in the metabolomics data:\n\n${dropped_columns.join(", ")}.`
        );
      }

      // Step 6: Filter table to matched numeric sample columns only
      omics_ft = omics_ft.select(matched_numeric_columns);
      omics_ft = omics_ft.dropna_rows("all");
      omics_ft = omics_ft.dropna_cols("all");

      session_state["rearranged_omics_table"] = omics_ft;
      st.caption(`**Dimension:** ${omics_ft.shape[0]} rows × ${omics_ft.shape[1]} columns`);
      st.dataframe(omics_ft);

      st.info(
        "Once you're satisfied with how the (proteomics/genomics) table looks, you can proceed to the next step: **Correlation Analysis**.\n\n" +
        "Since no hierarchical information was provided, a **one-to-one correlation** will be performed directly between the metabolomics data and the above omics data.\n\n" +
        "To continue to the next page, click on **Correlation Analysis** from the menu on the left."
      );
    } else {
      // If the user hasn't selected any option yet, show a message
      st.warning("Please select an option to proceed.");
    }
  } else {
    // If data is not available, display a message
    st.warning("Data for filtering is not available. Please load the data first.");
  }
}

/** Series.unique(): values in order of first appearance. */
function unique_values(values) {
  const out = [];
  for (const v of values) if (!out.some((o) => same_value(o, v))) out.push(v);
  return out;
}
