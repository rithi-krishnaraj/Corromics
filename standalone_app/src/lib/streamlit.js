// ===========================================================================
// A small stand-in for the parts of Streamlit that Corromics uses
//
// It keeps Streamlit's model so the pages can be written like the original
// scripts:
//   - a page is a function that runs from top to bottom and draws as it goes;
//   - every widget change re-runs the page ("rerun");
//   - widget values live in `session_state` under their key;
//   - st.button(...) is true only in the run its click started;
//   - st.stop() ends the run, st.rerun() starts a new one.
// A page may `await` long work (a Web Worker job); a newer rerun cancels it,
// just as interacting with a running Streamlit app stops the script.
// ===========================================================================

const session_state = {};

class StopRun extends Error {}       // st.stop()
class RerunRequest extends Error {}  // st.rerun()
class Cancelled extends Error {}     // a newer run took over

/** Everything about the run in progress. */
const run = {
  token: 0,            // increases with every rerun
  page: null,          // the page being shown (see main.js)
  cur: null,           // container that st.* calls draw into
  clicked: null,       // key of the button whose click started this run
  pending_click: null,
  expanded: {},        // open/closed state of expanders, by label
  tabs: {},            // selected tab, by tab labels
  pending_plots: [],   // plots waiting for their element to be on the page
};

// ---------------------------------------------------------------------------
// Small DOM helpers
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

const escape_html = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** h("div", { class: "x" }, child, ...) -> element */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el[k] = v;
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function download_blob(file_name, data, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime || "application/octet-stream" });
  const a = h("a", { href: URL.createObjectURL(blob), download: file_name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---------------------------------------------------------------------------
// Markdown (the subset Corromics' texts use)
// ---------------------------------------------------------------------------

/** textwrap.dedent */
function dedent(text) {
  const lines = text.split("\n");
  const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(cut)).join("\n");
}

/** Inline markdown: `code`, **bold**, *italic*, [links](url), hard line breaks. */
function markdown_inline(text, allow_html) {
  const codes = [];
  let s = text.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  if (!allow_html) s = escape_html(s);
  s = s
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+?)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<i>$2</i>")
    .replace(/ {2,}\n/g, "<br>")
    .replace(/\n/g, " ");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${escape_html(codes[i])}</code>`);
}

/** Markdown text -> HTML (headings, lists, tables, code blocks, paragraphs). */
function markdown(text, allow_html = false) {
  const lines = dedent(String(text)).replace(/^\s*\n/, "").replace(/\s+$/, "").split("\n");
  const indent_of = (l) => l.match(/^ */)[0].length;
  let out = "";
  let para = [];
  const lists = []; // open lists, innermost last: { indent, tag }

  const flush_para = () => {
    if (para.length) out += `<p>${markdown_inline(para.join("\n"), allow_html)}</p>`;
    para = [];
  };
  const close_lists = (indent) => {
    while (lists.length && lists[lists.length - 1].indent >= indent) out += `</li></${lists.pop().tag}>`;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const indent = indent_of(line);

    if (!trimmed) { flush_para(); continue; }

    if (trimmed.startsWith("```")) { // fenced code block
      flush_para();
      const code = [];
      while (++i < lines.length && !lines[i].trim().startsWith("```")) code.push(lines[i].slice(Math.min(indent, indent_of(lines[i]))));
      out += `<pre class="st-code">${escape_html(code.join("\n"))}</pre>`;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading && indent < 4) {
      flush_para();
      close_lists(0);
      const n = heading[1].length;
      out += `<div class="st-h${n}">${markdown_inline(heading[2], allow_html)}</div>`;
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(trimmed) && !lists.length) {
      flush_para();
      out += '<hr class="st-hr">';
      continue;
    }
    if (trimmed.startsWith("|") && i + 1 < lines.length && /^\|?\s*:?-{3,}/.test(lines[i + 1].trim())) {
      flush_para();
      if (lists.length && indent <= lists[lists.length - 1].indent) close_lists(indent);
      const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => markdown_inline(c.trim(), allow_html));
      let table = `<table class="md"><thead><tr>${cells(line).map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>`;
      i += 1;
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith("|")) {
        i += 1;
        table += `<tr>${cells(lines[i]).map((c) => `<td>${c}</td>`).join("")}</tr>`;
      }
      out += table + "</tbody></table>";
      continue;
    }
    const item = /^([-*]|\d+\.)\s+(.*)$/.exec(trimmed);
    if (item) {
      flush_para();
      const tag = /\d/.test(item[1]) ? "ol" : "ul";
      while (lists.length && lists[lists.length - 1].indent > indent) out += `</li></${lists.pop().tag}>`;
      const top = lists[lists.length - 1];
      if (top && top.indent === indent && top.tag === tag) out += "</li><li>";
      else {
        if (top && top.indent === indent) out += `</li></${lists.pop().tag}>`;
        lists.push({ indent, tag });
        out += `<${tag}><li>`;
      }
      out += markdown_inline(item[2], allow_html);
      continue;
    }
    // plain text: a paragraph, or more text inside the current list item
    if (lists.length && indent <= lists[lists.length - 1].indent && !para.length) {
      const prev = lines[i - 1] || "";
      if (!prev.trim()) close_lists(indent);
    }
    if (allow_html && trimmed.startsWith("<")) { flush_para(); out += line; continue; }
    para.push(trimmed + (/ {2,}$/.test(line) ? "  " : ""));
  }
  flush_para();
  close_lists(0);
  return out;
}

// ---------------------------------------------------------------------------
// Widgets keep their value in session_state[key]
// ---------------------------------------------------------------------------

/** Values compare like Python's ==, with NaN equal to NaN (option lists). */
const same_value = (a, b) => a === b || (Number.isNaN(a) && Number.isNaN(b));

/** The widget's current value: session_state[key] if valid, otherwise its default. */
function widget_value(key, default_value, is_valid = () => true) {
  if (key in session_state && is_valid(session_state[key])) return session_state[key];
  session_state[key] = default_value;
  return default_value;
}

/** A widget changed: store the value, call on_change, then rerun the page. */
function set_widget(key, value, on_change) {
  session_state[key] = value;
  if (on_change) on_change();
  rerun();
}

/** "<label> ⓘ" header used above most widgets. */
function widget_label(label, help) {
  return h("span", { class: "lab" },
    h("span", { html: markdown_inline(label, false) }),
    help ? h("span", { class: "help", title: help }, " ⓘ") : null);
}

function display_option(o) {
  return typeof o === "number" ? py_str(o, Number.isInteger(o) ? "int" : "float") : String(o);
}

// ---------------------------------------------------------------------------
// DeltaGenerator: a place on the page that st.* calls draw into
// ---------------------------------------------------------------------------

class DeltaGenerator {
  constructor(el, replace = false) {
    this._el = el;
    this.replace = replace; // st.empty(): each call replaces the content
  }

  get el() {
    return this._el;
  }

  add(node) {
    if (this.replace) this.el.replaceChildren();
    this.el.append(node);
    return node;
  }

  // ---- text ---------------------------------------------------------------
  markdown(text, { unsafe_allow_html = false } = {}) {
    // An HTML block (the styled message boxes) is shown as it is.
    const html = unsafe_allow_html && text.trim().startsWith("<") ? text : markdown(text, unsafe_allow_html);
    this.add(h("div", { class: "st-md", html }));
  }
  write(text) { this.markdown(String(text)); }
  title(text) { this.add(h("div", { class: "st-h1" }, text)); }
  header(text) { this.add(h("div", { class: "st-h2" }, text)); }
  subheader(text) { this.add(h("div", { class: "st-h3" }, text)); }
  caption(text) { this.add(h("div", { class: "st-caption", html: markdown(String(text)) })); }
  text(text) { this.add(h("pre", { class: "st-text" }, text)); }
  divider() { this.add(h("hr", { class: "st-hr" })); }

  // ---- alerts -------------------------------------------------------------
  _alert(kind, text) { this.add(h("div", { class: `banner ${kind}`, html: markdown(String(text)) })); }
  info(text) { this._alert("info", text); }
  warning(text) { this._alert("warn", text); }
  success(text) { this._alert("ok", text); }
  error(text) { this._alert("bad", text); }
  exception(err) {
    this.add(h("div", { class: "banner bad" },
      h("b", {}, err.name || "Error"), ": ", err.message || String(err),
      err.stack ? h("pre", { class: "st-trace" }, err.stack) : null));
  }

  image(src, { caption = null, use_container_width = false } = {}) {
    this.add(h("figure", { class: "st-img" },
      h("img", { src, alt: caption || "", style: use_container_width ? "width:100%" : null }),
      caption ? h("figcaption", {}, caption) : null));
  }

  // ---- layout -------------------------------------------------------------
  columns(spec, { gap = null } = {}) {
    const weights = typeof spec === "number" ? Array(spec).fill(1) : spec;
    const row = this.add(h("div", { class: "cols", style: `grid-template-columns:${weights.map((w) => `minmax(0,${w}fr)`).join(" ")}` }));
    return weights.map(() => new DeltaGenerator(row.appendChild(h("div", { class: "col" }))));
  }

  container() {
    return new DeltaGenerator(this.add(h("div")));
  }

  empty() {
    return new DeltaGenerator(this.add(h("div")), true);
  }

  expander(label, { expanded = false } = {}) {
    const open = label in run.expanded ? run.expanded[label] : expanded;
    const details = h("details", { class: "st-exp", open },
      h("summary", { html: markdown_inline(label, false) }));
    details.ontoggle = () => { run.expanded[label] = details.open; };
    const body = details.appendChild(h("div"));
    this.add(details);
    return new DeltaGenerator(body);
  }

  tabs(labels) {
    const id = labels.join("|");
    const selected = run.tabs[id] || 0;
    const bar = h("div", { class: "st-tabs", role: "tablist" });
    const bodies = labels.map((label, i) => {
      const body = h("div", { class: "st-tabbody", hidden: i !== selected });
      const tab = h("button", { class: "st-tab", role: "tab", "aria-selected": String(i === selected) }, label);
      tab.onclick = () => {
        run.tabs[id] = i;
        bar.querySelectorAll(".st-tab").forEach((t, j) => t.setAttribute("aria-selected", String(j === i)));
        bodies.forEach((b, j) => { b.hidden = j !== i; });
        flush_plots();
      };
      bar.append(tab);
      return body;
    });
    this.add(h("div", {}, bar, ...bodies));
    return bodies.map((b) => new DeltaGenerator(b));
  }

  // ---- status -------------------------------------------------------------
  progress(value) {
    const bar = h("i");
    const node = this.add(h("div", { class: "prog" }, h("div", { class: "b" }, bar)));
    const set = (v) => { bar.style.width = `${Math.round(Math.min(Math.max(v, 0), 1) * 100)}%`; };
    set(value);
    return { progress: set, node };
  }

  /** Shows "text" with a spinner; call .remove() when the work is done. */
  spinner(text) {
    return this.add(h("div", { class: "st-spinner" }, h("span", { class: "spinner" }), " ", text));
  }

  // ---- data ---------------------------------------------------------------
  dataframe(df, { use_container_width = true } = {}) {
    this.add(render_dataframe(df));
  }

  plotly_chart(fig, { use_container_width = true, config = {} } = {}) {
    const div = this.add(h("div", { class: "plot" }));
    const layout = { ...(fig.layout || {}) };
    if (use_container_width) delete layout.width;
    const full_config = {
      displaylogo: false,
      responsive: true,
      toImageButtonOptions: { format: session_state.image_format || "svg" },
      ...config,
    };
    run.pending_plots.push(() => Plotly.newPlot(div, fig.data, layout, full_config));
    if (div.isConnected) flush_plots();
  }

  // ---- widgets ------------------------------------------------------------
  button(label, { key = null, disabled = false, help = null, kind = "" } = {}) {
    key = key || `button:${label}`;
    const btn = h("button", { class: `act ${kind}`, disabled, title: help }, label);
    btn.onclick = () => { run.pending_click = key; rerun(); };
    this.add(h("div", { class: "btnrow" }, btn));
    return run.clicked === key;
  }

  /** data may be a string/Blob or a function that builds it (only when clicked). */
  download_button(label, data, { file_name, mime = "text/plain", key = null } = {}) {
    const btn = h("button", { class: "act" }, label);
    btn.onclick = () => download_blob(file_name, typeof data === "function" ? data() : data, mime);
    this.add(h("div", { class: "btnrow" }, btn));
  }

  selectbox(label, options, { index = 0, key = null, format_func = display_option, help = null, on_change = null } = {}) {
    key = key || `selectbox:${label}`;
    const value = widget_value(key, options.length ? options[index] : null,
      (v) => options.some((o) => same_value(o, v)));
    const sel = h("select", {});
    options.forEach((o, i) => sel.append(h("option", { value: i, selected: same_value(o, value) }, format_func(o))));
    sel.onchange = () => set_widget(key, options[Number(sel.value)], on_change);
    this.add(h("label", { class: "w" }, widget_label(label, help), sel));
    return value;
  }

  multiselect(label, options, { default: default_value = [], key = null, help = null } = {}) {
    key = key || `multiselect:${label}`;
    const value = widget_value(key, [...default_value],
      (v) => Array.isArray(v) && v.every((x) => options.some((o) => same_value(o, x))));
    const box = h("div", { class: "ms" });
    value.forEach((v, i) => {
      const x = h("button", { class: "ms-x", title: "Remove" }, "×");
      x.onclick = (e) => { e.preventDefault(); set_widget(key, value.filter((_, j) => j !== i)); };
      box.append(h("span", { class: "ms-chip" }, display_option(v), x));
    });
    const rest = options.filter((o) => !value.some((v) => same_value(o, v)));
    const add = h("select", { class: "ms-add" }, h("option", { value: "" }, value.length ? "" : "Choose an option"));
    rest.forEach((o, i) => add.append(h("option", { value: i }, display_option(o))));
    add.onchange = () => { if (add.value !== "") set_widget(key, [...value, rest[Number(add.value)]]); };
    if (rest.length) box.append(add);
    this.add(h("label", { class: "w" }, widget_label(label, help), box));
    return value;
  }

  radio(label, options, { index = 0, key = null, horizontal = false, format_func = display_option, help = null, on_change = null } = {}) {
    key = key || `radio:${label}`;
    const value = widget_value(key, options[index], (v) => options.some((o) => same_value(o, v)));
    const group = h("div", { class: `st-radio${horizontal ? " h" : ""}`, role: "radiogroup" },
      widget_label(label, help));
    const name = `radio-${key}`;
    options.forEach((o) => {
      const input = h("input", { type: "radio", name, checked: same_value(o, value) });
      input.onchange = () => set_widget(key, o, on_change);
      group.append(h("label", {}, input, h("span", { html: markdown_inline(format_func(o), false) })));
    });
    this.add(group);
    return value;
  }

  checkbox(label, { value = false, key = null, on_change = null, help = null } = {}) {
    key = key || `checkbox:${label}`;
    const checked = widget_value(key, value, (v) => typeof v === "boolean");
    const input = h("input", { type: "checkbox", checked });
    input.onchange = () => set_widget(key, input.checked, on_change);
    this.add(h("label", { class: "st-check", title: help },
      input, h("span", { html: markdown_inline(label, false) })));
    return checked;
  }

  number_input(label, { min_value = null, max_value = null, value = null, step = null, format = null, help = null, key = null, on_change = null } = {}) {
    key = key || `number_input:${label}`;
    const is_int = Number.isInteger(value ?? 0) && Number.isInteger(step ?? 1) && !format;
    if (value === null) value = min_value ?? 0;
    const clamp = (v) => Math.min(Math.max(v, min_value ?? -Infinity), max_value ?? Infinity);
    let current = widget_value(key, value, (v) => typeof v === "number" && !Number.isNaN(v));
    if (clamp(current) !== current && !Number.isNaN(clamp(current))) current = session_state[key] = clamp(current);
    const show = (v) => (format ? fmt_printf(v, format) : is_int ? String(v) : fmt_f(v, 2));

    const input = h("input", { type: "text", inputmode: "decimal", value: show(current) });
    const commit = (v) => {
      if (Number.isNaN(v)) { input.value = show(current); return; }
      v = clamp(is_int ? Math.round(v) : v);
      if (v !== current) set_widget(key, v, on_change);
      else input.value = show(current);
    };
    input.onchange = () => commit(Number(input.value.trim()));
    input.onkeydown = (e) => { if (e.key === "Enter") input.blur(); };
    const step_by = (sign) => { const s = step ?? (is_int ? 1 : 0.01); commit(current + sign * s); };
    const minus = h("button", { class: "step", title: "Decrement" }, "−");
    const plus = h("button", { class: "step", title: "Increment" }, "+");
    minus.onclick = (e) => { e.preventDefault(); step_by(-1); };
    plus.onclick = (e) => { e.preventDefault(); step_by(1); };
    this.add(h("label", { class: "w" }, widget_label(label, help), h("div", { class: "num" }, input, minus, plus)));
    return current;
  }

  text_input(label, { value = "", max_chars = null, key = null, help = null } = {}) {
    key = key || `text_input:${label}`;
    const current = widget_value(key, value, (v) => typeof v === "string");
    const input = h("input", { type: "text", value: current, maxlength: max_chars });
    input.onchange = () => set_widget(key, input.value);
    this.add(h("label", { class: "w" }, widget_label(label, help), input));
    return current;
  }

  text_area(label, { value = "", key = null, placeholder = null, height = null, help = null } = {}) {
    key = key || `text_area:${label}`;
    const current = widget_value(key, value, (v) => typeof v === "string");
    const area = h("textarea", { placeholder, style: height ? `height:${height}px` : null });
    area.value = current;
    area.onchange = () => set_widget(key, area.value);
    this.add(h("label", { class: "w" }, widget_label(label, help), area));
    return current;
  }

  slider(label, { min_value = 0, max_value = 100, value = null, step = 1, key = null, help = null } = {}) {
    key = key || `slider:${label}`;
    const current = widget_value(key, value ?? min_value, (v) => typeof v === "number" && v >= min_value && v <= max_value);
    const shown = h("span", { class: "rv" }, String(current));
    const input = h("input", { type: "range", min: min_value, max: max_value, step, value: current });
    input.oninput = () => { shown.textContent = input.value; };
    input.onchange = () => set_widget(key, Number(input.value));
    this.add(h("label", { class: "w" }, widget_label(label, help), h("div", { class: "rng" }, input, shown)));
    return current;
  }

  select_slider(label, { options, value = null, key = null, help = null } = {}) {
    key = key || `select_slider:${label}`;
    const current = widget_value(key, value ?? options[0], (v) => options.some((o) => same_value(o, v)));
    const shown = h("span", { class: "rv" }, display_option(current));
    const input = h("input", { type: "range", min: 0, max: options.length - 1, step: 1, value: options.indexOf(current) });
    input.oninput = () => { shown.textContent = display_option(options[Number(input.value)]); };
    input.onchange = () => set_widget(key, options[Number(input.value)]);
    this.add(h("label", { class: "w" }, widget_label(label, help), h("div", { class: "rng" }, input, shown)));
    return current;
  }

  /** Returns the uploaded file ({ name, size, text | rows }) or null. */
  file_uploader(label, { type = [], key = null, help = null } = {}) {
    key = key || `file_uploader:${label}`;
    const current = widget_value(key, null);
    const input = h("input", { type: "file", accept: type.map((t) => "." + t).join(",") });
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      status.textContent = `Reading ${file.name}…`;
      try {
        set_widget(key, await read_uploaded_file(file));
      } catch (err) {
        status.textContent = `Could not read ${file.name}: ${err.message}`;
      }
    };
    const status = h("span", { class: "st-caption" });
    const box = h("div", { class: "upload" }, input, status);
    if (current) {
      const x = h("button", { class: "ms-x", title: "Remove file" }, "×");
      x.onclick = (e) => { e.preventDefault(); set_widget(key, null); };
      status.append(`📄 ${current.name} (${(current.size / 1024).toFixed(1)} KB) `, x);
    } else {
      status.textContent = `Limit ${MAX_UPLOAD_SIZE_MB} MB per file • ${type.map((t) => t.toUpperCase()).join(", ")}`;
    }
    this.add(h("label", { class: "w" }, widget_label(label, help), box));
    return current;
  }
}

/** The main area: st.* calls draw into whatever container is current. */
class MainArea extends DeltaGenerator {
  get el() {
    return run.cur.el;
  }
}

const st = new MainArea(null);

/** `with container:` -> within(container, () => { ... }) */
function within(container, fn) {
  const saved = run.cur;
  run.cur = container;
  try {
    return fn();
  } finally {
    run.cur = saved;
  }
}

st.stop = () => { throw new StopRun(); };
st.rerun = () => { throw new RerunRequest(); };

// ---------------------------------------------------------------------------
// Uploaded files
// ---------------------------------------------------------------------------

const MAX_UPLOAD_SIZE_MB = 512; // .streamlit/config.toml: maxUploadSize

/** Read a File once, at upload: text for csv/tsv/txt, rows of cells for xlsx. */
async function read_uploaded_file(file) {
  if (file.size > MAX_UPLOAD_SIZE_MB * 1024 * 1024) throw new Error(`File must be ${MAX_UPLOAD_SIZE_MB} MB or smaller.`);
  const ext = file.name.split(".").pop().toLowerCase();
  if (ext === "xlsx") {
    // pd.read_excel: SheetJS (src/vendor/xlsx-0.18.5.full.min.js) reads the first sheet
    const book = XLSX.read(await file.arrayBuffer(), { type: "array" });
    const sheet = book.Sheets[book.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "" })
      .map((r) => r.map((v) => (v === null || v === undefined ? "" : String(v))));
    return { name: file.name, size: file.size, rows };
  }
  return { name: file.name, size: file.size, text: await file.text() };
}


// ---------------------------------------------------------------------------
// Tables (st.dataframe)
// ---------------------------------------------------------------------------

const MAX_TABLE_CELLS = 60000;

function render_dataframe(df) {
  const [n_rows, n_cols] = df.shape;
  const shown = Math.min(n_rows, Math.max(20, Math.floor(MAX_TABLE_CELLS / Math.max(1, n_cols + 1))));
  const head = h("tr", {}, h("th", { class: "l" }, df.index_name || ""), ...df.columns.map((c) => h("th", {}, c)));
  const body = h("tbody");
  for (let i = 0; i < shown; i++) {
    const tr = h("tr", {}, h("td", { class: "ix" }, df.index[i]));
    for (const c of df.columns) {
      const v = df.data[c][i];
      tr.append(h("td", { class: df.is_numeric(c) ? null : "l" }, display_cell(df, c, v)));
    }
    body.append(tr);
  }
  const csv = h("button", { class: "link" }, "Download as CSV");
  csv.onclick = () => download_blob("data.csv", df.to_csv(), "text/csv");
  return h("div", {},
    h("div", { class: "df" }, h("table", {}, h("thead", {}, head), body)),
    h("div", { class: "df-foot" },
      shown < n_rows ? `Showing the first ${fmt_int(shown)} of ${fmt_int(n_rows)} rows.` : "", csv));
}

/** Short cell text for the screen (files keep full precision). */
function display_cell(df, c, v) {
  if (v === null || v === undefined || (typeof v === "number" && Number.isNaN(v))) return "None";
  if (df.formats[c]) return df.formats[c](v);
  if (typeof v !== "number") return py_str(v);
  if (df.dtypes[c] === "int" || v === 0) return String(v);
  const a = Math.abs(v);
  return a >= 1e-4 && a < 1e12 ? String(Number(v.toFixed(4))) : v.toExponential(4);
}

// ---------------------------------------------------------------------------
// @st.cache_data: remember results by their arguments
// ---------------------------------------------------------------------------

const all_caches = [];

/** Results are reused when called again with the very same arguments (===). */
function cache_data(fn) {
  let entries = [];
  all_caches.push(() => { entries = []; });
  return function (...args) {
    for (const e of entries) {
      if (e.args.length === args.length && e.args.every((a, i) => same_value(a, args[i]))) return e.result;
    }
    const result = fn(...args);
    entries.unshift({ args, result });
    if (entries.length > 8) entries.pop();
    return result;
  };
}

/** st.cache_data.clear() */
function clear_all_caches() {
  all_caches.forEach((clear) => clear());
}

// ---------------------------------------------------------------------------
// Running a page
// ---------------------------------------------------------------------------

/** Draw any plots whose element is now visible on the page. */
function flush_plots() {
  const waiting = run.pending_plots;
  run.pending_plots = [];
  for (const draw of waiting) draw();
}

/**
 * Await something inside a page. If a newer run starts in the meantime, this
 * throws Cancelled so the old run stops drawing.
 */
async function wait(promise) {
  const token = run.token;
  const value = await promise;
  if (token !== run.token) throw new Cancelled();
  return value;
}

/** Re-run the current page from the top (like Streamlit after a widget change). */
async function rerun() {
  const token = ++run.token;
  cancel_running_jobs();
  set_running(true);

  // The page draws into fresh containers; they replace the old ones once the
  // synchronous part of the run is done, so the page doesn't flicker.
  const page_root = h("div", { class: `page ${run.page.css || ""}` });
  const sidebar_root = h("div");
  run.cur = new DeltaGenerator(page_root);
  st.sidebar = new DeltaGenerator(sidebar_root);
  run.clicked = run.pending_click;
  run.pending_click = null;
  run.pending_plots = [];

  const running = run.page.render();
  const main = $("main");
  const scroll = main.scrollTop;
  main.replaceChildren(page_root);
  $("side-content").replaceChildren(sidebar_root);
  main.scrollTop = scroll;
  flush_plots();

  try {
    await running;
  } catch (err) {
    if (token !== run.token || err instanceof Cancelled || err instanceof StopRun) return;
    if (err instanceof RerunRequest) { setTimeout(rerun, 0); return; }
    console.error(err);
    st.exception(err);
  } finally {
    if (token === run.token) set_running(false);
  }
}

/** The "RUNNING…" note in the header, as in Streamlit's top-right corner. */
function set_running(on) {
  const el = $("running");
  if (el) el.hidden = !on;
}
