import assert from "node:assert/strict";
import test from "node:test";

import { degenerateRepairMessage, degenerateTail, repetitiveSourceTail, repetitiveSourceRepairMessage } from "../src/logic/degenerate-output.js";

// Across all stored TB2 runs, 27 of 29 rejected outputs were unterminated JSON.
// Two different faults wear that one label:
//   dna-insert turn 20  13,087 chars ending ...ctgctgctgctgctg   (sampling loop)
//   dna-insert turn 38  26,747 chars, coherent, cut mid-comment  (genuinely big)
// They need opposite advice, and the server runs with repeat-penalty and
// presence-penalty both disabled, so nothing damps the loop.

test("catches the DNA-base loop that actually happened", () => {
  const raw = '{"a":"shell","c":"python3 -c \\"seq=\'' + "ctg".repeat(2000);
  const d = degenerateTail(raw);
  assert.ok(d, "expected degeneration");
  assert.ok("ctg".includes(d.unit) || d.unit.includes("ctg") || d.unit === "ctg" || d.repeats >= 12);
});

test("catches the whitespace loop", () => {
  const d = degenerateTail("some real output here" + "\n\n ".repeat(900));
  assert.ok(d, "expected degeneration");
  assert.ok(d.repeats >= 12);
});

test("a long but LEGITIMATE action is not degeneration", () => {
  const code = Array.from({ length: 400 }, (_, i) => `    print(compute_row(${i}), header[${i}], scale)`).join("\n");
  assert.equal(degenerateTail(`{"a":"write_file","p":"x.py","content":"${code}`), null,
    "distinct lines are not a repeating fragment");
});

test("short outputs are never flagged", () => {
  assert.equal(degenerateTail("abcabcabcabc"), null);
  assert.equal(degenerateTail(""), null);
  assert.equal(degenerateTail(null), null);
});

test("the repair tells it to STOP PASTING, not to shrink", () => {
  const msg = degenerateRepairMessage({ unit: "ctg", repeats: 900 }, "solve.py");
  assert.match(msg, /REPETITION LOOP/);
  assert.match(msg, /did not run out of room/);
  assert.match(msg, /read it at runtime/);
  assert.doesNotMatch(msg, /emit a smaller/i, "that is the OTHER fault's advice");
});

test('detects whole function repetition with varying names and fixture values', () => {
  const source = Array.from({length: 18}, (_, i) =>
    `    @staticmethod\n    def sample_${i}():\n        orders = [{'id': 'order-${i}', 'quantity': ${i}}]\n        path = Path('sample_${i}.json')\n        path.write_text(json.dumps(orders))\n        return str(path)`).join('\n\n');
  assert.equal(degenerateTail(source), null, 'this is not a short-fragment loop');
  const repeated = repetitiveSourceTail(source);
  assert.ok(repeated);
  assert.ok(repeated.repeats >= 8);
  assert.match(repetitiveSourceRepairMessage(repeated, 'checks.py'), /actual assertions/);
});

test('ordinary long code, short shared helpers and literal tables do not trigger source recovery', () => {
  for (const source of ['', null,
    'def helper():\n    return 1\n',
    Array.from({length: 500}, (_, i) => `    print(compute_row(${i}), header[${i}], scale)`).join('\n'),
    Array.from({length: 500}, (_, i) => `    {"id": ${i}, "value": "entry-${i}"},`).join('\n'),
  ]) assert.equal(repetitiveSourceTail(source), null);
});

test('detects expanding multiline fixture data without any helper functions', () => {
  const records = Array.from({length: 50}, (_, i) => `    {\n        'id': 'order-${i}',\n        'region': 'region-${i}',\n        'category': 'sample',\n        'status': 'open',\n        'items': [\n            {'sku': 'sku-${i}', 'quantity': ${i}, 'shipped': 0, 'unit_cents': 100},\n        ],\n    },`).join('\n');
  const result = repetitiveSourceTail(`FIXTURES = [\n${records}`);
  assert.ok(result);
  assert.equal(result.unit, 'multiline source windows');
});
