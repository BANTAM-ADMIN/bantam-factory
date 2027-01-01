// A count of eligible keys can be correct while a sum still includes amounts
// from ineligible parents. Observe the actual joins, independently of names.
export function dependentAggregates(text) {
  return /\b(?:sql|sqlite|postgres(?:ql)?|mysql)\b/i.test(text)
    && /\b(?:sum|total|count|net|aggregate)\w*\b/i.test(text)
    && /\b(?:with|having)\s+at least one\b|\b(?:qualifying|eligible)\b/i.test(text)
    && /\b(?:on|for|from|of)\s+(?:only\s+)?(?:those|these|qualifying|eligible)\b/i.test(text);
}

// Advisory for a narrow, inspectable shape. Only compare simple equalities
// between aliases at the same level. Never run a query or read the workspace.
export function aggregateEditHint(source, task) {
  if (source.length > 64000 || /["`\[\]]/.test(source)) return '';
  const sql = source.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*'/g, ' ').toLowerCase();
  // Equal per-key amounts on two different keys remain two contributions.
  // COUNT(DISTINCT key) is unrelated to SUM(DISTINCT value).
  if (/\bsum\s*\(\s*distinct\b/.test(sql) && /\bjoin\b/.test(sql)
      && !/\bsum\s*(?:\(|of\b)?\s*(?:the\s+)?(?:distinct|unique)\b/i.test(task)) {
    return '\n[aggregate review] SUM(DISTINCT value) drops equal totals on different keys. If two eligible keys each contribute 7, their sum must be 14. Group once per key and use ordinary SUM on those rows. Keep DISTINCT on key counts if requested. Verify equal amounts and regenerate derived files.';
  }
  let outer = '', depth = 0;
  for (const ch of sql) {
    if (ch === ')' && --depth < 0) return '';
    if (!depth) outer += ch;
    if (ch === '(') depth++;
  }
  if (depth || !/\bsum\s*\(/.test(sql) || /\b(?:union|except|intersect|filter)\b|;\s*\S/.test(outer)) return '';
  const groups = new Map();
  const join = /\bleft\s+(?:outer\s+)?join\s+(?:\(\)|\w+(?:\.\w+)?)\s+(?:as\s+)?(\w+)\s+on\s+(\w+\.\w+)\s*=\s*(\w+\.\w+)(?=\s*(?:$|;|(?:left|right|inner|outer|cross|full|join|where|group|order|having|limit)\b))/g;
  for (const [, alias, left, right] of outer.matchAll(join)) {
    if (left.startsWith(alias + '.') === right.startsWith(alias + '.')) continue;
    const [child, parent] = left.startsWith(alias + '.') ? [left, right] : [right, left];
    if (!groups.has(parent)) groups.set(parent, new Map());
    groups.get(parent).set(alias, child);
  }
  // A CASE, FILTER or a qualified join predicate can already guard a
  // contribution. Do not diagnose a guarded sum or a composite join.
  const sums = new Set([...sql.matchAll(/\bsum\s*\(\s*(\w+)\.\w+\s*\)/g)].map(m => m[1]));
  const count = /\bcount\s*\(\s*(?:distinct\s+)?(case\s+when\s+)?((\w+)\.\w+)/.exec(sql);
  if (!count) return '';
  const [, guarded, counted, countAlias] = count;
  const where = outer.split(/\bwhere\b/)[1] || '';
  for (const [parent, keys] of groups) {
    if (keys.size < 2 || [...keys.keys()].some(alias => where.includes(alias + '.'))) continue;
    if (!guarded && counted === parent) {
      const examples = [...keys.values()].slice(0, 3).join(', ');
      return '\n[aggregate review] COUNT on ' + parent + ' includes parents without qualifying rows. The LEFT JOIN keys '
        + examples + ' are independent. Count the qualifying side and link dependent totals to that same key. Test a secondary-only row before regenerating output.';
    }
    const primary = keys.get(countAlias);
    if (!primary) continue;
    const dependent = [...keys].filter(([a, k]) => k !== primary && sums.has(a)).slice(0, 4);
    if (!dependent.length) continue;
    const links = dependent.map(([, k]) => k + ' = ' + primary).join(', ');
    return '\n[aggregate review] Independent LEFT JOINs on ' + parent
      + ' let a secondary sum contribute even when ' + primary + ' is absent. For totals restricted to the counted keys, use these ON predicates: '
      + links + '. Trace a secondary-only key, rerun the check and regenerate any derived files.';
  }
  return '';
}
