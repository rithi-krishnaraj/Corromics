// ===========================================================================
// A very small pandas.DataFrame stand-in
//
// Only the operations Corromics uses. A frame is never changed in place:
// every method returns a new frame (unchanged columns are shared), so a
// frame kept in session_state or in a cache can't be modified by accident.
//
//   index    row labels (strings), like df.index
//   columns  column names (strings), like df.columns
//   data     { name: array }  numbers (NaN = missing) or strings (null = missing)
//   dtypes   { name: "int" | "float" | "object" }
//   formats  optional { name: fn(value) -> string } for printing a column
// ===========================================================================

class DataFrame {
  constructor({ index = [], columns = [], data = {}, dtypes = {}, index_name = null, formats = {} } = {}) {
    this.index = index;
    this.columns = columns;
    this.data = data;
    this.dtypes = dtypes;
    this.index_name = index_name;
    this.formats = formats;
  }

  get shape() {
    return [this.index.length, this.columns.length];
  }

  /** df.empty: no rows or no columns. */
  get empty() {
    return this.index.length === 0 || this.columns.length === 0;
  }

  col(name) {
    if (!(name in this.data)) throw new Error(`KeyError: '${name}'`);
    return this.data[name];
  }

  has(name) {
    return this.columns.includes(name);
  }

  is_numeric(name) {
    return this.dtypes[name] === "int" || this.dtypes[name] === "float";
  }

  /** A new frame with some fields replaced. */
  _with(changes) {
    return new DataFrame({
      index: this.index, columns: this.columns, data: this.data, dtypes: this.dtypes,
      index_name: this.index_name, formats: this.formats, ...changes,
    });
  }

  copy() {
    return this._with({});
  }

  /** df[columns] */
  select(columns) {
    const data = {}, dtypes = {}, formats = {};
    for (const c of columns) {
      data[c] = this.col(c);
      dtypes[c] = this.dtypes[c];
      if (this.formats[c]) formats[c] = this.formats[c];
    }
    return this._with({ columns: [...columns], data, dtypes, formats });
  }

  /** df.select_dtypes(include="number") */
  select_dtypes_number() {
    return this.select(this.columns.filter((c) => this.is_numeric(c)));
  }

  /** df.iloc[rows] for a list of row positions. */
  take(rows) {
    const data = {};
    for (const c of this.columns) {
      const src = this.data[c];
      const out = new Array(rows.length);
      for (let i = 0; i < rows.length; i++) out[i] = src[rows[i]];
      data[c] = out;
    }
    return this._with({ index: rows.map((i) => this.index[i]), data });
  }

  /** df[mask] for a boolean mask over the rows. */
  filter(mask) {
    const rows = [];
    for (let i = 0; i < mask.length; i++) if (mask[i]) rows.push(i);
    return this.take(rows);
  }

  /** df.loc[labels]: rows by index label (the first row with that label). */
  loc(labels) {
    const pos = new Map();
    this.index.forEach((label, i) => { if (!pos.has(label)) pos.set(label, i); });
    return this.take(labels.map((label) => {
      if (!pos.has(label)) throw new Error(`KeyError: '${label}'`);
      return pos.get(label);
    }));
  }

  head(n = 5) {
    return this.take(Array.from({ length: Math.min(n, this.index.length) }, (_, i) => i));
  }

  /** df[name] = values (a new column goes to the end). */
  with_column(name, values, dtype = null) {
    const columns = this.columns.includes(name) ? this.columns : [...this.columns, name];
    if (dtype === null) dtype = infer_dtype(values);
    return this._with({
      columns,
      data: { ...this.data, [name]: values },
      dtypes: { ...this.dtypes, [name]: dtype },
    });
  }

  /** df.drop(columns=..., errors="ignore") */
  drop(columns) {
    return this.select(this.columns.filter((c) => !columns.includes(c)));
  }

  /** df.rename(columns=mapping) where mapping is a function or an object/Map. */
  rename(mapping) {
    const fn = typeof mapping === "function" ? mapping
      : mapping instanceof Map ? (c) => (mapping.has(c) ? mapping.get(c) : c)
      : (c) => (c in mapping ? mapping[c] : c);
    const columns = [], data = {}, dtypes = {}, formats = {};
    for (const c of this.columns) {
      const n = fn(c);
      columns.push(n);
      data[n] = this.data[c];
      dtypes[n] = this.dtypes[c];
      if (this.formats[c]) formats[n] = this.formats[c];
    }
    return this._with({ columns, data, dtypes, formats });
  }

  /** df.set_index(name): the column becomes the row labels. */
  set_index(name) {
    const values = this.col(name);
    const dtype = this.dtypes[name];
    const index = Array.from(values, (v) => py_str(v, dtype));
    return this.drop([name])._with({ index, index_name: name });
  }

  /** Is the cell at row i of column c missing (NaN / None)? */
  is_missing(c, i) {
    const v = this.data[c][i];
    return v === null || v === undefined || (typeof v === "number" && Number.isNaN(v));
  }

  /** df.dropna(how="all") (rows) or df.dropna(how="any") (rows). */
  dropna_rows(how = "any", subset = null) {
    const cols = subset || this.columns;
    const mask = this.index.map((_, i) => {
      const missing = cols.filter((c) => this.is_missing(c, i)).length;
      return how === "all" ? missing < cols.length || cols.length === 0 : missing === 0;
    });
    return this.filter(mask);
  }

  /** df.dropna(axis=1, how=...) */
  dropna_cols(how = "any") {
    const n = this.index.length;
    return this.select(this.columns.filter((c) => {
      let missing = 0;
      for (let i = 0; i < n; i++) if (this.is_missing(c, i)) missing++;
      return how === "all" ? missing < n || n === 0 : missing === 0;
    }));
  }

  /** df[cols].sum(axis=1), skipping NaN (as pandas does). */
  row_sums(cols = this.columns) {
    const out = new Array(this.index.length).fill(0);
    for (const c of cols) {
      const v = this.data[c];
      for (let i = 0; i < out.length; i++) if (!Number.isNaN(v[i])) out[i] += v[i];
    }
    return out;
  }

  /** df[cols].var(axis=1): sample variance (ddof=1), skipping NaN. */
  row_var(cols = this.columns) {
    return this.index.map((_, i) => {
      const vals = cols.map((c) => this.data[c][i]).filter((v) => !Number.isNaN(v));
      const n = vals.length;
      if (n < 2) return NaN;
      const mean = vals.reduce((a, b) => a + b, 0) / n;
      return vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1);
    });
  }

  /** df.T for a numeric frame. */
  transpose() {
    const data = {}, dtypes = {};
    const all_int = this.columns.every((c) => this.dtypes[c] === "int");
    this.index.forEach((label, i) => {
      data[label] = this.columns.map((c) => this.data[c][i]);
      dtypes[label] = all_int ? "int" : this.columns.every((c) => this.is_numeric(c)) ? "float" : "object";
    });
    return new DataFrame({ index: [...this.columns], columns: [...this.index], data, dtypes });
  }

  /** One cell as text, the way pandas prints it. */
  cell_text(c, i) {
    const v = this.data[c][i];
    if (this.formats[c]) return this.formats[c](v);
    return py_str(v, this.dtypes[c]);
  }

  /** df.to_csv(sep=..., index=...) (missing values become empty cells). */
  to_csv({ sep = ",", index = true } = {}) {
    const quote = (s) => (s.includes(sep) || /["\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const lines = [];
    const header = (index ? [this.index_name || ""] : []).concat(this.columns);
    lines.push(header.map(quote).join(sep));
    for (let i = 0; i < this.index.length; i++) {
      const row = index ? [quote(this.index[i])] : [];
      for (const c of this.columns) row.push(this.is_missing(c, i) ? "" : quote(this.cell_text(c, i)));
      lines.push(row.join(sep));
    }
    return lines.join("\n") + "\n";
  }
}

/** pd.concat([a, b], axis=0) for frames with the same columns. */
function concat_rows(a, b) {
  const data = {}, dtypes = {};
  for (const c of a.columns) {
    data[c] = Array.from(a.data[c]).concat(Array.from(b.data[c]));
    const t1 = a.dtypes[c], t2 = b.dtypes[c];
    dtypes[c] = t1 === t2 ? t1 : (t1 !== "object" && t2 !== "object") ? "float" : "object";
  }
  return new DataFrame({
    index: [...a.index, ...b.index], columns: [...a.columns], data, dtypes,
    index_name: a.index_name === b.index_name ? a.index_name : null,
  });
}

/** The dtype pandas would give a column of these values. */
function infer_dtype(values) {
  let all_int = true;
  for (const v of values) {
    if (typeof v !== "number") return "object";
    if (!Number.isInteger(v)) all_int = false;
  }
  return all_int && values.length > 0 ? "int" : "float";
}

// ---------------------------------------------------------------------------
// Reading tables (pd.read_csv)
// ---------------------------------------------------------------------------

/** pandas' default na_values. */
const PANDAS_NA_VALUES = new Set([
  "", "#N/A", "#N/A N/A", "#NA", "-1.#IND", "-1.#QNAN", "-NaN", "-nan", "1.#IND",
  "1.#QNAN", "<NA>", "N/A", "NA", "NULL", "NaN", "None", "n/a", "nan", "null",
]);

const INT_RE = /^[+-]?\d+$/;
const FLOAT_RE = /^[+-]?(\d+\.?\d*([eE][+-]?\d+)?|\.\d+([eE][+-]?\d+)?|inf|infinity)$/i;

/** Split delimited text into rows of cells, honouring "quoted, cells". */
function parse_delimited(text, sep) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // byte order mark
  // Fast path for the usual case: no quoting at all.
  if (!text.includes('"')) {
    return text.replace(/\r/g, "").split("\n").filter((line) => line !== "").map((line) => line.split(sep));
  }
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  // pandas skips blank lines
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

/** Rows of text cells (first row = header) -> DataFrame, with pandas' type inference. */
function frame_from_rows(rows) {
  if (!rows.length) return new DataFrame();
  // Header: empty names become "Unnamed: i", repeated names get ".1", ".2", ...
  const seen = {};
  const columns = rows[0].map((name, i) => {
    let n = name === "" ? `Unnamed: ${i}` : name;
    if (n in seen) {
      let k = seen[n] + 1;
      while (`${n}.${k}` in seen) k++;
      seen[n] = k;
      n = `${n}.${k}`;
    }
    seen[n] = 0;
    return n;
  });

  const body = rows.slice(1);
  const data = {}, dtypes = {};
  columns.forEach((c, j) => {
    const raw = body.map((r) => (j < r.length ? r[j] : ""));
    const missing = raw.map((s) => PANDAS_NA_VALUES.has(s));
    const present = raw.filter((_, i) => !missing[i]);
    if (present.every((s) => INT_RE.test(s.trim())) && present.length && !missing.includes(true)) {
      dtypes[c] = "int";
      data[c] = raw.map((s) => Number(s.trim()));
    } else if (present.every((s) => FLOAT_RE.test(s.trim()))) {
      dtypes[c] = "float";
      data[c] = raw.map((s, i) => (missing[i] ? NaN : parse_number(s.trim())));
    } else {
      dtypes[c] = "object";
      data[c] = raw.map((s, i) => (missing[i] ? null : s));
    }
  });
  return new DataFrame({ index: body.map((_, i) => String(i)), columns, data, dtypes });
}

function parse_number(s) {
  const lower = s.toLowerCase().replace(/^\+/, "");
  if (lower === "inf" || lower === "infinity") return Infinity;
  if (lower === "-inf" || lower === "-infinity") return -Infinity;
  return Number(s);
}

/** pd.read_csv(text, sep=sep) */
function read_csv(text, sep = ",") {
  return frame_from_rows(parse_delimited(text, sep));
}
