// ===========================================================================
// The files the Streamlit app reads from disk: example-data/*.csv and
// assets/*.png.
//
// build.py puts them into Corromics.html:
//   <script type="text/plain" data-file="example-data/x.csv">  gzip + base64
//   <script type="text/plain" data-asset="assets/x.png">       data: URL
// When src/index.html is opened directly (no build), they are fetched
// from the Corromics folder instead (this needs a local web server).
// ===========================================================================

/** "assets/x.png" -> image URL, filled in by load_assets(). */
const ASSETS = {};

/** "example-data/x.csv" -> file text, filled in by prepare_example_files(). */
const EXAMPLE_FILES = new Map();

function load_assets() {
  for (const el of document.querySelectorAll("script[data-asset]")) {
    ASSETS[el.dataset.asset] = el.textContent.trim();
  }
  // Without a build, use the image files next to the app.
  for (const name of ["assets/corromics_icon.png", "assets/corromics_full_logo.png"]) {
    if (!(name in ASSETS)) ASSETS[name] = "../../" + name;
  }
}

/** base64 text of a gzip file -> the uncompressed text. */
async function gunzip_base64(b64) {
  const bytes = Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

/** Decode (or fetch) the example files so open_df() can read them. */
async function prepare_example_files(paths) {
  for (const path of paths) {
    if (EXAMPLE_FILES.has(path)) continue;
    const el = document.querySelector(`script[data-file="${path}"]`);
    const text = el
      ? await gunzip_base64(el.textContent)
      : await fetch("../../" + path).then((r) => {
        if (!r.ok) throw new Error(`FileNotFoundError: ${path}`);
        return r.text();
      });
    EXAMPLE_FILES.set(path, text);
  }
}

function example_file_text(path) {
  if (!EXAMPLE_FILES.has(path)) throw new Error(`FileNotFoundError: [Errno 2] No such file or directory: '${path}'`);
  return EXAMPLE_FILES.get(path);
}
