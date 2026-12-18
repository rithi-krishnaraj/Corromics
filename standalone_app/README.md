# Corromics — standalone HTML app

`Corromics.html` is the Corromics Streamlit app in a single HTML file. Open it
in a browser (Chrome, Edge, Firefox or Safari). Nothing to install, and no data leaves the
computer: all calculations run in the browser. It also works offline: Plotly
(`src/vendor/plotly-2.35.0.min.js`) and SheetJS for `.xlsx` files
(`src/vendor/xlsx-0.18.5.full.min.js`) are built into the file.

The pages, texts, widgets, defaults and results are the same as in the Streamlit app:

| Streamlit app                     | Standalone app                        |
|-----------------------------------|---------------------------------------|
| `Home.py`                         | `src/pages/home.js`                   |
| `pages/1_Load_Input_Data.py`      | `src/pages/load_input_data.js`        |
| `pages/2_Correlation_Analysis.py` | `src/pages/correlation_analysis.js`   |
| `src/<name>.py`                   | `src/<name>.js` (same function names) |
| `src/vendor/sparcc3/`             | `src/vendor/sparcc3.js`               |

`src/lib/` has small stand-ins for the libraries the Python code uses:

- `streamlit.js`: `st.*` widgets, `session_state`, reruns, `@st.cache_data`
- `dataframe.js`: the pandas `DataFrame` operations Corromics uses, and `read_csv`
- `numpy_random.js`: numpy's legacy random generator (Mersenne Twister), so `np.random.seed(42)` gives the same decoy table
- `scipy_stats.js`: `pearsonr`, `spearmanr` and the Benjamini-Hochberg correction (`multipletests(method="fdr_bh")`)
- `pyformat.js`: Python's number formatting (`repr(float)`, `f"{x:.2e}"`, …)
- `worker_bridge.js`: runs the long calculations in a Web Worker (the Python app uses a process pool)

## Building

The files in `src/` are the source. To rebuild `Corromics.html` after changing them:

```bash
python build.py
```

The build copies the scripts into the page and adds the example data
(`example-data/*.csv`, gzip-compressed) and the logos from the Corromics folder.
The Streamlit app's files are only read, never changed.

While developing, you can also open `src/index.html` through a local web server
started in the Corromics folder (`python -m http.server`). It then reads the example data from
`example-data/`, and runs the calculations on the page instead of in a worker.

## Checked against the Streamlit app

The Streamlit app was run headless (`streamlit.testing.AppTest`) next to this
app (headless Edge) on the CorrOmics manuscript example dataset. Default settings, then
"Run Correlation Analysis" and "Apply FDR", for each method:

| Method               | Result                                                                                                                       |
|----------------------|------------------------------------------------------------------------------------------------------------------------------|
| Spearman             | every output identical, character for character                                                                              |
| Distance correlation | every output identical, character for character                                                                              |
| Pearson              | same tables, FDR curve and filtered edges; estimates differ in the last digit or two (≈1e-15 relative) |
| SparCC               | same tables; estimates agree to ≈1e-9 relative                                                                               |

"Every output" means the metabolomics, binned, decoy and node tables, the target and decoy scores
(estimates, p-values, BH-corrected p-values, R²), the FDR curves, the FDR-filtered table and the
GraphML file. The GraphML is written exactly as networkx writes it.

The decoy tables are identical because `np.random.seed(42)` gives the same permutations. SparCC's Dirichlet draws
match numpy too. The remaining Pearson digits come from numpy's BLAS dot product, whose
summation order depends on the processor. SparCC's come from its linear solver (LAPACK in numpy).

On the same computer, the runs took 10–45 s here and 2.5–10 min in the Streamlit app.

## Differences from the Streamlit app

- **Joint-RPCA** needs Gemelli (Python), so it is disabled here, as in the
  native Windows installation of Corromics.
- **Fragments.** On the Correlation Analysis page, every widget change reruns
  the whole page rather than one `@st.fragment`. For the metabolite intensity/variance
  filters, each run starts from the unfiltered table, so the filters don't stack across
  reruns. The correlation estimate at the top of that section shows the count *after*
  filtering.
- **Widget values are kept when you switch pages** (Streamlit resets the widgets of
  a page you leave). Loaded data and results are kept in both.
- **Sample column order** for "Yes" (hierarchical metadata) on Load Input Data:
  Python takes the sample columns from a `set`, so their order can change between
  runs. Here they are sorted. Results per sample pair don't depend on this order.
- **Available memory** for the SparCC memory check: browsers don't report free memory.
  The app uses `navigator.deviceMemory` (Chrome/Edge, at most 8 GB) or assumes 4 GB.
- **Mode.** The app always runs in "local" mode (10 million correlation limit), as
  set in `.streamlit/secrets.toml`.
- **Downloads** (CSV, GraphML) are built when the button is clicked. The plot camera button
  saves in the format chosen under Settings.
- **Large tables** show their first rows on screen; "Download as CSV" below
  each table saves all of it.
