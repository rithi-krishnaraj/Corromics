// ===========================================================================
// src/molnet.py
//
// networkx is not available in the browser, so write_graphml_networkx() below
// writes the GraphML text the same way nx.write_graphml(G, path) does for the
// MultiDiGraph Corromics builds.
// ===========================================================================

/** A value with the Python type networkx sees: "double", "long" or "string". */
function graphml_value(value, dtype) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (dtype === "int" && Number.isInteger(value)) return { type: "long", text: String(value) };
    return { type: "double", text: py_float(value) };
  }
  return { type: "string", text: String(value) };
}

function _graphml_safe_value(value) {
  // pd.isna(value) -> None
  if (value === null || value === undefined || (typeof value === "number" && Number.isNaN(value))) return null;
  return value;
}

function _add_edge_attribute(attributes, output_name, edge_table, i, source_name) {
  if (!edge_table.has(source_name)) return;

  const value = _graphml_safe_value(edge_table.data[source_name][i]);
  if (value !== null) {
    const format = edge_table.formats[source_name];
    attributes.set(output_name, format
      ? { type: "string", text: format(value) }
      : graphml_value(value, edge_table.dtypes[source_name]));
  }
}

function has_graphml_edge_columns(edge_table) {
  const required_columns = ["Feature", "Variable", "Estimate"];
  return (
    edge_table instanceof DataFrame
    && !edge_table.empty
    && required_columns.every((c) => edge_table.has(c))
  );
}

/**
 * Generate a GraphML file from the node and edge tables.
 *
 * Parameters:
 * node_table (DataFrame): DataFrame containing node information.
 * edge_table (DataFrame): DataFrame containing edge (correlation) information.
 *
 * Returns the GraphML text (Python wrote it to output_file).
 */
function generate_graphml_corromics(node_table, edge_table) {
  // Create a directed graph that allows multiple edges between nodes:
  // nodes: id -> Map(attribute -> value); edges: "source\0target" -> { source, target, attributes }
  const nodes = new Map();
  const edges = new Map();
  const add_node = (id, attributes = new Map()) => {
    if (!nodes.has(id)) nodes.set(id, new Map());
    for (const [k, v] of attributes) nodes.get(id).set(k, v); // later values update earlier ones
  };

  // Fetch node and edge tables from Streamlit session state if not provided
  if (node_table === null || node_table === undefined) node_table = session_state["node_table"];
  if (edge_table === null || edge_table === undefined) edge_table = session_state["filtered_target"];

  if (!node_table || !edge_table) {
    st.error("Missing node or edge table data.");
    return null;
  }

  if (!has_graphml_edge_columns(edge_table)) return null;

  // Add nodes with attributes (node_data.to_dict())
  for (let r = 0; r < node_table.index.length; r++) {
    const attributes = new Map();
    for (const c of node_table.columns) {
      attributes.set(c, graphml_value(node_table.data[c][r], node_table.dtypes[c]) || { type: "double", text: "nan" });
    }
    add_node(node_table.index[r], attributes);
  }

  // Edge ends: Feature becomes its leading digits (the metabolite node id) where it has them
  const feature = edge_table.col("Feature").map((f) => {
    const m = /^\d+/.exec(String(f));
    return m ? m[0] : String(f);
  });
  const variable = edge_table.col("Variable").map(String);
  const estimate = edge_table.col("Estimate");

  // Add edges with attributes from edge_table
  for (let i = 0; i < feature.length; i++) {
    const clusterid1 = feature[i];
    const clusterid2 = variable[i];

    // Add nodes if missing
    if (!nodes.has(clusterid1)) add_node(clusterid1, new Map([["node_names", graphml_value(clusterid1)]]));
    if (!nodes.has(clusterid2)) add_node(clusterid2, new Map([["node_names", graphml_value(clusterid2)]]));

    // Add the sign of the correlation estimate
    const e = estimate[i];
    const sign_estimate = e > 0 ? 1 : e < 0 ? -1 : 0;

    const edge_attributes = new Map([
      ["Correlation_Score", graphml_value(e, "float")],
      ["Sign_Score", graphml_value(sign_estimate, "int")],
      ["Absolute_Correlation_Score", graphml_value(Math.abs(e), "float")],
    ]);
    _add_edge_attribute(edge_attributes, "P_Value", edge_table, i, "P-value");
    _add_edge_attribute(edge_attributes, "BH_Corrected_P_Value", edge_table, i, "BH-Corrected P-Value");
    _add_edge_attribute(edge_attributes, "R2", edge_table, i, "R2");
    _add_edge_attribute(edge_attributes, "Method", edge_table, i, "Method");

    // Add the edge (key="primary": a repeated pair updates the same edge)
    const edge_key = `${clusterid1}\u0000${clusterid2}`;
    if (!edges.has(edge_key)) edges.set(edge_key, { source: clusterid1, target: clusterid2, attributes: new Map() });
    for (const [k, v] of edge_attributes) edges.get(edge_key).attributes.set(k, v);
  }

  // ✅ Write the graph to GraphML
  return write_graphml_networkx(nodes, edges);
}

/** The text nx.write_graphml writes for a MultiDiGraph (keys listed newest first). */
function write_graphml_networkx(nodes, edges) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const esc_attr = (s) => esc(s).replace(/"/g, "&quot;").replace(/\n/g, "&#10;").replace(/\r/g, "&#13;").replace(/\t/g, "&#09;");

  const keys = new Map(); // "scope|name|type" -> id
  const key_lines = [];
  const key_id = (scope, name, type) => {
    const k = `${scope}|${name}|${type}`;
    if (!keys.has(k)) {
      const id = `d${keys.size}`;
      keys.set(k, id);
      key_lines.unshift(`<key id="${id}" for="${scope}" attr.name="${esc_attr(name)}" attr.type="${type}"/>`);
    }
    return keys.get(k);
  };
  const data_lines = (scope, attributes) => [...attributes]
    .map(([name, v]) => `  <data key="${key_id(scope, name, v.type)}">${esc(v.text)}</data>`);

  const body = [];
  for (const [id, attributes] of nodes) {
    const lines = data_lines("node", attributes);
    body.push(lines.length
      ? `<node id="${esc_attr(id)}">\n${lines.join("\n")}\n</node>`
      : `<node id="${esc_attr(id)}"/>`);
  }
  // networkx lists the edges node by node (in node order): all edges out of the first node, ...
  const edges_by_source = new Map();
  for (const edge of edges.values()) {
    if (!edges_by_source.has(edge.source)) edges_by_source.set(edge.source, []);
    edges_by_source.get(edge.source).push(edge);
  }
  for (const id of nodes.keys()) {
    for (const { source, target, attributes } of edges_by_source.get(id) || []) {
      const lines = data_lines("edge", attributes);
      const open = `<edge source="${esc_attr(source)}" target="${esc_attr(target)}" id="primary"`;
      body.push(lines.length ? `${open}>\n${lines.join("\n")}\n</edge>` : `${open}/>`);
    }
  }

  return (
    "<?xml version='1.0' encoding='utf-8'?>\n" +
    '<graphml xmlns="http://graphml.graphdrawing.org/xmlns" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
    'xsi:schemaLocation="http://graphml.graphdrawing.org/xmlns http://graphml.graphdrawing.org/xmlns/1.0/graphml.xsd">' +
    key_lines.join("\n") + (key_lines.length ? "\n" : "") +
    '<graph edgedefault="directed">' + body.join("\n") + (body.length ? "\n" : "") +
    "</graph></graphml>"
  );
}

/**
 * Generate GraphML bytes without writing a persistent file into the project.
 */
function generate_graphml_download_data(node_table, edge_table) {
  return generate_graphml_corromics(node_table, edge_table);
}

function render_correlation_graphml_download(
  node_table,
  edge_table,
  method,
  file_name,
  key,
  allowed_methods = ["pearson", "spearman", "sparcc", "distance_corr", "joint_rpca"],
) {
  if (!allowed_methods.includes(method)) return;

  if (node_table === null || node_table === undefined) {
    st.info("GraphML download will be available after the node table is created.");
    return;
  }

  if (!has_graphml_edge_columns(edge_table)) return;

  // The file is built when the button is clicked.
  st.download_button(
    "Download GraphML",
    () => generate_graphml_download_data(node_table, edge_table) || "",
    { file_name, mime: "application/graphml+xml", key },
  );
}
