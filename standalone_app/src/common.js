// ===========================================================================
// src/common.py
// ===========================================================================

function clear_cache_button() {
  if (st.button("Clear Cache")) {
    // Clear cache for both newer and older Streamlit versions
    clear_all_caches();
    st.success("Cache cleared!");
  }
}

// initialize global session state variables if not already present
// DataFrames

function v_space(n, col = null) {
  for (let i = 0; i < n; i++) {
    if (col) col.write("");
    else st.write("");
  }
}

function page_setup() {
  // streamlit configs (page title, icon and wide layout are set in index.html)
  for (const key of dataframe_names) {
    if (!(key in session_state)) session_state[key] = new DataFrame();
  }
  if (!("data_preparation_done" in session_state)) session_state["data_preparation_done"] = false;

  within(st.sidebar, () => {
    within(st.expander("⚙️ Settings", { expanded: true }), () => {
      st.selectbox("image export format", ["svg", "png", "jpeg", "webp"], { key: "image_format" });
    });
    v_space(1);
    // Add the clear cache button
    clear_cache_button();
    v_space(1);

    st.image(ASSETS["assets/corromics_full_logo.png"], { use_container_width: true });
  });
}

const dataframe_names = ["md", "ft", "nw", "an_gnps", "an_analog"];

function reset_dataframes() {
  for (const key of dataframe_names) session_state[key] = new DataFrame();
}

/** The text of a table file: an uploaded file, or one of the bundled example files. */
function file_text(file) {
  if (typeof file === "string") return example_file_text(file);
  return file.text;
}

/** Parse a table file once; later calls with the same file (path or upload) reuse the result. */
const read_table_cache = new Map();
function read_table(file, sep) {
  const cached = read_table_cache.get(file);
  if (cached && cached.sep === sep) return cached.df;
  const df = file.rows ? frame_from_rows(file.rows) : read_csv(file_text(file), sep);
  if (read_table_cache.size > 12) read_table_cache.clear();
  read_table_cache.set(file, { sep, df });
  return df;
}

function open_df(file) {
  const separators = { txt: "\t", tsv: "\t", csv: "," };
  try {
    const ext = (typeof file === "string" ? file : file.name).split(".").pop();
    let df;
    if (ext !== "xlsx") {
      if (!(ext in separators)) throw new Error(`KeyError: '${ext}'`);
      df = read_table(file, separators[ext]);
    } else {
      df = read_table(file, null); // pd.read_excel: the rows were read at upload
    }

    // sometimes dataframes get saved with unnamed index, that needs to be removed
    if (df.has("Unnamed: 0")) df = df.drop(["Unnamed: 0"]);
    return df;
  } catch (err) {
    return new DataFrame();
  }
}

/**
 * Read FBMN-Stats feature table without dropping the first (index) column.
 * Unlike open_df(), this keeps 'Unnamed: 0' so we can use it as sample IDs.
 */
function open_stats_ft(file) {
  const separators = { txt: "\t", tsv: "\t", csv: "," };
  try {
    const ext = (typeof file === "string" ? file : file.name).split(".").pop();
    if (ext !== "xlsx") return read_table(file, separators[ext] || ",");
    return read_table(file, null);
  } catch (err) {
    return new DataFrame();
  }
}

function show_table(df, title = "", col = null) {
  col = col || st;
  col.download_button("Download Table", () => df.to_csv({ sep: "\t" }), {
    file_name: title.replaceAll(" ", "-") + ".tsv",
  });
  col.dataframe(df, { use_container_width: true });
}

function show_fig(fig, download_name, container_width = true) {
  // Set default image format to 'svg' if not specified in session state
  const image_format = session_state["image_format"] || "svg";

  st.plotly_chart(fig, {
    use_container_width: container_width,
    config: {
      displaylogo: false,
      modeBarButtonsToRemove: ["zoom", "pan", "select", "lasso", "zoomin", "autoscale", "zoomout", "resetscale"],
      toImageButtonOptions: { filename: download_name, format: image_format },
    },
  });
}

// download_plotly_figure() is not ported: no page uses it, and it needs kaleido.

function get_max_correlation_limit() {
  const limits = {
    restricted: 1_000_000, // Safe limit for restricted (cloud/GNPS/streamlit)
    local: 10_000_000, // Safe upper limit for local mode
  };
  return session_state.is_restricted_mode ? limits.restricted : limits.local;
}

function initialize_app() {
  // The standalone app runs on the user's own computer, in the browser, so it
  // uses the same setting as .streamlit/secrets.toml: environment mode "local".
  const environment_mode = "local";

  // Store in session state for global access
  session_state.is_restricted_mode = ["gnps", "streamlit"].includes(environment_mode);

  // Optional: warning if restricted mode is active
  within(st.sidebar, () => {
    if (session_state.is_restricted_mode) {
      st.warning(`⚠️ Restricted mode is active: \nMax correlation limit: **${fmt_int(get_max_correlation_limit())}**`);
    } else {
      st.success(`App running in **local mode**.\nMax correlation limit: **${fmt_int(get_max_correlation_limit())}**`);
    }
  });
}
