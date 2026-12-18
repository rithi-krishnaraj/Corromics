// ===========================================================================
// Python-style formatting
//
// Small helpers so numbers in tables, messages and downloaded files are
// written the way Python / pandas write them in the Streamlit app
// (e.g. 1e-05 instead of 0.00001, 1.0 instead of 1, "1.23e-05" for :.2e).
// ===========================================================================

/** repr(float): the shortest digits that round-trip, in Python's layout. */
function py_float(x) {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";

  const sign = x < 0 ? "-" : "";
  const [mantissa, exponent] = Math.abs(x).toExponential().split("e");
  const digits = mantissa.replace(".", "");
  const e = Number(exponent);

  // Python switches to scientific notation below 1e-4 and from 1e16 on.
  if (e < -4 || e >= 16) {
    const m = digits.length > 1 ? digits[0] + "." + digits.slice(1) : digits;
    const sign_e = e < 0 ? "-" : "+";
    return `${sign}${m}e${sign_e}${String(Math.abs(e)).padStart(2, "0")}`;
  }
  if (e < 0) return `${sign}0.${"0".repeat(-e - 1)}${digits}`;
  const int_part = digits.slice(0, e + 1).padEnd(e + 1, "0");
  const frac_part = digits.slice(e + 1) || "0";
  return `${sign}${int_part}.${frac_part}`;
}

/** str(value) for a value of the given pandas dtype ("int", "float", "object"). */
function py_str(value, dtype = "object") {
  if (value === null || value === undefined) return "nan";
  if (Array.isArray(value)) {
    const item = (v) => (typeof v === "string" ? `'${v}'` : py_str(v, Number.isInteger(v) ? "int" : "float"));
    return "[" + value.map(item).join(", ") + "]";
  }
  if (typeof value === "number") {
    if (dtype === "int" && Number.isInteger(value)) return String(value);
    return py_float(value);
  }
  return String(value);
}

/** f"{x:.{digits}e}", e.g. fmt_e(1.2345e-5, 2) -> "1.23e-05". */
function fmt_e(x, digits = 2) {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  const [m, e] = x.toExponential(digits).split("e");
  const sign = e[0] === "-" ? "-" : "+";
  return `${m}e${sign}${e.replace(/^[+-]/, "").padStart(2, "0")}`;
}

/** f"{x:.{digits}f}" */
function fmt_f(x, digits = 2) {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  return x.toFixed(digits);
}

/** f"{x:.{digits}%}", e.g. fmt_pct(0.5, 1) -> "50.0%". */
function fmt_pct(x, digits = 1) {
  return fmt_f(x * 100, digits) + "%";
}

/** f"{n:,}", e.g. fmt_int(1000000) -> "1,000,000". */
function fmt_int(n) {
  return Number(n).toLocaleString("en-US", { maximumFractionDigits: 20 });
}

/** str(df.shape), e.g. "(225, 48)". */
function fmt_shape(df) {
  const [r, c] = df.shape;
  return `(${r}, ${c})`;
}

/** printf-style "%.2e" / "%.2f" / "%d" used by st.number_input(format=...). */
function fmt_printf(x, format) {
  const m = /^%0?\.?(\d*)([efd])$/.exec(format || "");
  if (!m) return String(x);
  const digits = m[1] === "" ? 6 : Number(m[1]);
  if (m[2] === "e") return fmt_e(x, digits);
  if (m[2] === "f") return fmt_f(x, digits);
  return String(Math.round(x));
}
