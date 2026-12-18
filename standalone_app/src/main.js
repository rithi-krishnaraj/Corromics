// ===========================================================================
// Start-up: the page list in the sidebar (Streamlit builds it from Home.py
// and the files in pages/), then the first run of the Home page.
// ===========================================================================

const PAGES = [
  { label: "Home", render: page_home, css: "home" },
  { label: "Load Input Data", render: page_load_input_data },
  { label: "Correlation Analysis", render: page_correlation_analysis },
];

function show_page(page) {
  run.page = page;
  // Like Streamlit, open/closed expanders and selected tabs start fresh on a new page.
  run.expanded = {};
  run.tabs = {};
  document.querySelectorAll("#side-pages .pg").forEach((b) => b.setAttribute("aria-selected", String(b.page === page)));
  $("main").scrollTop = 0;
  rerun();
}

function build_page_list() {
  const list = $("side-pages");
  for (const page of PAGES) {
    const b = h("button", { class: "pg" }, page.label);
    b.page = page;
    b.onclick = () => show_page(page);
    list.append(b);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  load_assets();
  $("favicon").href = ASSETS["assets/corromics_icon.png"];
  build_page_list();
  show_page(PAGES[0]);
});
