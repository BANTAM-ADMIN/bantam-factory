import { dependentAggregates, aggregateEditHint } from "./dependent-aggregates.js";
import { actionEdits } from "./edit-actions.js";

// Preserve distinctions the caller explicitly requires. This is advisory:
// neither a test result nor permission to change the supplied checks.
export function collectionContractGuidance(task) {
  const text = typeof task === 'string' ? task.slice(0, 12000) : '';
  const notes = [];
  if (comparesMultisets(text)) {
    const python = /\bpython(?:3(?:\.\d+)?)?\b|\.py\b/i.test(text);
    notes.push('For multiset differences, subtract frequencies in each direction, including shared keys. Set subtraction loses partial shortages.'
      + (python ? ' In Python use .elements() on BOTH collections.Counter differences before sorting. Iterating a Counter directly returns each key only once.' : '')
      + ' Check a shared key with a difference greater than one. Run any requested file generation before the last standalone test.');
  }
  if (/\b(?:null|None|undefined)\b[`'"]?\s+(?:is|as|remains|counts as)\s+(?:an?\s+)?(?:real|valid|explicit|legitimate|meaningful|distinct)\b/i.test(text)
      && /\b(?:missing|absent|delet\w*)\b/i.test(text) && /\b(?:keys?|dict\w*|maps?|merge\w*|fields?|propert\w*)\b/i.test(text)) {
    notes.push('Keep a missing key distinct from a stored null value. Use membership or a private sentinel to track absence. Test deletion and explicit null separately.');
  }
  if (dependentAggregates(text)) {
    notes.push('Aggregate each source once per key. Build totals FROM qualifying keys q LEFT JOIN secondary amounts s ON s.key = q.key. Join that result back to the requested groups to retain empty groups. Count q.key. A secondary row without q must contribute nothing.');
  }
  if (/\b(?:trim|strip|remove)\w*\b/i.test(text) && /\bquot(?:es?|ed|ing)\b/i.test(text)
      && /\b(?:preserve|retain|keep)\b[^.!?\n]{0,90}\bescaped\s+(?:white\s*space|spaces?)\b/i.test(text)) {
    notes.push('Track protection per character while parsing. Every escaped character is protected even outside quotes. Trim only unprotected edge whitespace before joining the field. Test an escaped space alone and next to ordinary padding.');
  }
  return notes.length ? '[Collection checks · advisory]\n' + notes.join('\n') : '';
}

function comparesMultisets(text) {
  return /\bmultisets?\b/i.test(text)
      && /\b(?:compar(?:e[ds]?|ing|ison)|diff(?:erences?)?|reconcil(?:e[ds]?|ing|iation)|subtract(?:ion|ing|ed)?|excess|shortfall)\b/i.test(text);
}

// Only inspect the submitted text. This is a lint hint, never a passing
// receipt or an automatic rewrite. Counter iteration yields distinct keys.
export function collectionEditHint(task, action) {
  if (typeof task !== 'string') return '';
  const request = task.slice(0, 12000);
  if (dependentAggregates(request)) {
    for (const { path, text } of actionEdits(action)) {
      if (!/\.sql$/i.test(path)) continue;
      const hint = aggregateEditHint(text, request);
      if (hint) return hint;
    }
  }
  if (!comparesMultisets(request)) return '';
  for (const { path, text } of actionEdits(action)) {
    if (!path.endsWith('.py')) continue;
    const code = text.slice(0, 64000).replace(/#[^\n]*/g, '');
    const counters = new Set();
    // Recognize simple assignments and pair unpacking on one line. Skip
    // ambiguous expressions instead of guessing the types of operands.
    for (const line of code.split('\n')) {
      const bind = /^\s*([A-Za-z_]\w*)\s*(?:,\s*([A-Za-z_]\w*)\s*)?=\s*(?:collections\.)?Counter\s*\(/.exec(line);
      if (!bind) continue;
      if (bind[2] && !/\)\s*,\s*(?:collections\.)?Counter\s*\(/.test(line)) continue;
      counters.add(bind[1]);
      if (bind[2]) counters.add(bind[2]);
    }
    for (const m of code.matchAll(/\b(?:sorted|list|tuple|set)\(\s*(\w+)\s*-\s*(\w+)\s*\)/g)) {
      if (counters.has(m[1]) && counters.has(m[2])) {
        return '\n[collection review] Iterating a Counter difference returns each distinct key once. If repeated output is required, expand the difference with .elements() before collecting it. Assert a difference greater than one in both directions, then rerun the original checks.';
      }
    }
    if (/\bset\(\s*\w+\s*\)\s*-\s*set\(\s*\w+\s*\)/.test(code)) {
      return '\n[collection review] Set subtraction cannot distinguish two positive counts of the same key. Verify that the final result still accounts for their difference. Assert the partial shortage and the reverse case.';
    }
  }
  return '';
}
