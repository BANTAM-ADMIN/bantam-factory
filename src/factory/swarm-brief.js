// The coordinator selects numbered statements. Only the operator's original
// bytes can enter a scoped public contract. Unassigned statements are shared.
export function splitBrief(text) {
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  return [...segmenter.segment(text)].map(s => s.segment);
}

export function briefSchema(parts) {
  return { type: "array", items: { type: "integer", minimum: 1, maximum: parts.length } };
}

function ids(values, length) {
  if (!Array.isArray(values) || values.some(n => !Number.isSafeInteger(n) || n < 1 || n > length))
    throw Error("sections must be valid numbered statements from the public brief");
  return [...new Set(values)].sort((a,b) => a - b);
}

export function briefRouting(parts, proposal) {
  const assigned = new Set();
  const routes = proposal.modules.map(m => {
    const sections = ids(m.sections, parts.length);
    for (const n of sections) assigned.add(n);
    return { id: m.id, sections };
  });
  const shared = new Set(ids(proposal.shared, parts.length));
  for (let i = 1; i <= parts.length; i++) if (!assigned.has(i)) shared.add(i);
  return { schema: 1, parts, shared: [...shared].sort((a,b) => a - b), routes };
}

// Opt-in, for checked files which the operator declares independent.
// The first word "id.mjs" or "id.mjs:" addresses a whole line to that
// file. Prose and unlabeled continuation lines remain common. A line
// naming multiple outputs is shared too. Preserve the exact line endings.
export function independentAssignments(text, ownerIds) {
  const parts = text.split(/(?<=\n)/);
  const sections = new Map(ownerIds.map(id => [id, []]));
  const shared = [];
  for (const [i, part] of parts.entries()) {
    const label = /^\s*([a-z][a-z0-9-]*)\.mjs(?=\s|:|$)/.exec(part)?.[1];
    if (!label) { shared.push(i+1); continue; }
    if (!sections.has(label)) throw Error("no operator check for labeled output " + label + ".mjs");
    const names=part.matchAll(/(?<![\w-])([a-z][a-z0-9-]*)\.mjs\b/g);
    if ([...names].some(match => sections.has(match[1]) && match[1] !== label)) shared.push(i+1);
    else sections.get(label).push(i+1);
  }
  const modules = ownerIds.map(id => ({
    id, sections: sections.get(id), dependsOn: [],
    brief: "Implement " + id + ".mjs independently. Do not import other assigned files.",
    handoff: "Use the original public requirements and the operator's check for this file.",
  }));
  return { parts, proposal: { shared, modules } };
}

export function scopedRequirements(plan) {
  if (plan.routing === undefined) return () => plan.requirements;
  const { schema, parts, shared, routes } = plan.routing ?? {};
  if (schema !== 1 || !Array.isArray(parts) || !parts.length || parts.some(s => typeof s !== "string")
      || parts.join("") !== plan.requirements || !Array.isArray(routes)
      || routes.length !== plan.modules.length || new Set(routes.map(r => r?.id)).size !== routes.length
      || plan.modules.some(m => !routes.some(r => r?.id === m?.id)))
    throw Error("invalid statement routing in swarm plan");
  const normalized = briefRouting(parts, { shared, modules: routes });
  const common = new Set(normalized.shared);
  const scopes = new Map(normalized.routes.map(({id,sections}) => {
    const include = new Set(sections);
    const text = parts.filter((_, i) => include.has(i+1) || common.has(i+1)).join("").trim();
    return [id, text || plan.requirements];
  }));
  return id => scopes.get(id);
}
