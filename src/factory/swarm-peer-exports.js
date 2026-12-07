import { parse } from "acorn";
import { base, recursive } from "acorn-walk";

// Report only public identifiers, parameter names and bounded literal shapes.
// Dynamic initializers and re-exports still have names; their runtime values
// cannot be inferred here.
const printableName = value => typeof value === "string" && /^[A-Za-z_$][\w$]{0,63}$/.test(value);
const nameOf = node => node?.type === "Identifier" ? node.name : node?.value;

function boundNames(pattern) {
  if (pattern.type === "Identifier") return [pattern.name];
  const names = [];
  recursive(pattern, null, {VariablePattern(node) { names.push(node.name); }, Expression() {}}, base, "Pattern");
  return names;
}

function parameter(node) {
  if (node.type === "AssignmentPattern") return parameter(node.left) + "?";
  if (node.type === "RestElement") return "..." + parameter(node.argument);
  if (node.type === "ObjectPattern") return "{}";
  if (node.type === "ArrayPattern") return "[]";
  return printableName(node.name) ? node.name : "…";
}

function shape(node, depth, bindings) {
  if (!node) return "";
  if (node.type === "Literal") return node.regex ? "RegExp" : node.value === null ? "null" : typeof node.value;
  if (node.type === "TemplateLiteral") return "string";
  if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) {
    const params = node.params.slice(0, 8).map(parameter);
    if (node.params.length > 8) params.push("…");
    return "(" + params.join(", ") + ")";
  }
  if (node.type === "ClassDeclaration" || node.type === "ClassExpression") return "class";
  if (node.type === "CallExpression" && !bindings.has("Object") && node.arguments.length === 1
      && node.callee.type === "MemberExpression" && !node.callee.computed
      && node.callee.object.name === "Object" && node.callee.property.name === "freeze"
      && ["ObjectExpression", "ArrayExpression"].includes(node.arguments[0].type))
    return shape(node.arguments[0], depth, bindings);
  if (node.type === "ArrayExpression") {
    if (!node.elements.length || depth >= 3 || node.elements.length > 128) return "array";
    const element = shape(node.elements[0], depth + 1, bindings);
    return element && node.elements.every(item => shape(item, depth + 1, bindings) === element) ? element + "[]" : "array";
  }
  if (node.type !== "ObjectExpression") return "";
  if (depth >= 2) return "object";
  const fields = [];
  let partial = false;
  for (const prop of node.properties) {
    const key = nameOf(prop.key);
    if (prop.type !== "Property" || prop.computed || !printableName(key)) { partial = true; continue; }
    if (fields.length >= 8) { partial = true; break; }
    const type = prop.kind === "init" ? shape(prop.value, depth + 1, bindings) : "";
    fields.push(key + (type ? ": " + type : ""));
  }
  if (partial) fields.push("…");
  return "{" + fields.join(", ") + "}";
}

export function summarizeSwarmExports(source) {
  if (typeof source !== "string" || Buffer.byteLength(source) > 131072) return "";
  let body;
  try { ({body} = parse(source, {ecmaVersion: "latest", sourceType: "module"})); }
  catch { return ""; }
  const bindings = new Map();
  for (const statement of body) {
    const decl = statement.declaration ?? statement;
    if (decl.type === "VariableDeclaration") {
      for (const item of decl.declarations) {
        for (const name of boundNames(item.id)) bindings.set(name, item.id.type === "Identifier" ? item.init : null);
      }
    } else if (decl.type === "ImportDeclaration") {
      for (const item of decl.specifiers) bindings.set(item.local.name, null);
    } else if (decl.id?.name) bindings.set(decl.id.name, decl);
  }
  const rows = [];
  function add(name, value) {
    if (!printableName(name) || rows.length >= 20) return;
    const type = shape(value, 0, bindings);
    const row = name + (type.startsWith("(") ? type : type ? ": " + type : "");
    rows.push(row.length > 260 ? row.slice(0, 259) + "…" : row);
  }
  for (const statement of body) {
    const decl = statement.declaration;
    if (statement.type === "ExportDefaultDeclaration") add("default", decl.type === "Identifier" ? bindings.get(decl.name) : decl);
    if (statement.type === "ExportAllDeclaration") add(nameOf(statement.exported), null);
    if (statement.type !== "ExportNamedDeclaration") continue;
    if (decl?.type === "VariableDeclaration") {
      for (const item of decl.declarations) for (const name of boundNames(item.id)) add(name, bindings.get(name));
    } else if (decl?.id) add(decl.id.name, decl);
    for (const item of statement.specifiers) add(nameOf(item.exported), statement.source ? null : bindings.get(nameOf(item.local)));
  }
  return rows.join("\n");
}
