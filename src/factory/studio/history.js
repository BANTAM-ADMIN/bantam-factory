// The event journal remains complete. Only the projection sent back to the model changes.
export const studioContextEdit = {
  name: "studio_context",
  description:
    "Replace your working notes and select which visible history turns to keep. Preserve important interfaces, exceptions, evidence and unresolved work. Source files can still be reread. The operator goal and original journal are preserved.",
  inputSchema: {
    type: "object",
    properties: {
      keepTurns: {
        type: "array",
        maxItems: 160,
        items: { type: "integer", minimum: 1 },
      },
      notes: { type: "string", maxLength: 6000 },
    },
    required: ["keepTurns", "notes"],
    additionalProperties: false,
  },
};

export function rollingStudioHistory(history) {
  const recent = [];
  let chars = 0;
  for (const row of history.slice(-18).reverse()) {
    const size = JSON.stringify(row).length;
    if (chars + size > 64000 && recent.length) break;
    recent.unshift(row);
    chars += size;
  }
  return recent;
}

export function editStudioHistory(visible, args) {
  const keep = args?.keepTurns;
  if (
    !Array.isArray(keep) ||
    keep.length > 160 ||
    typeof args.notes !== "string" ||
    args.notes.length > 6000
  )
    throw Error("Provide keepTurns and up to 6000 characters of working notes");
  const available = new Set(visible.map((row) => row.turn));
  if (
    new Set(keep).size !== keep.length ||
    keep.some((turn) => !available.has(turn))
  )
    throw Error("Choose unique turn numbers from visible history");
  const selected = new Set(keep);
  return {
    rows: visible.filter((row) => selected.has(row.turn)),
    notes: args.notes,
  };
}

// Keep the newest contiguous suffix that fits alongside the fixed prompt and reserved output.
// Use bytes as a cheap upper bound for small text and the worker's tokenizer near its limit.
export async function fitStudioHistory(
  history,
  { render, countTokens, budget },
) {
  const fits = async (start) => {
    const text = render(history.slice(start));
    return (
      Buffer.byteLength(text) <= budget || (await countTokens(text)) <= budget
    );
  };
  if (await fits(0)) return history;
  if (!(await fits(history.length)))
    throw Error("Studio's fixed prompt exceeds this slot's context budget");
  let low = 0,
    high = history.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (await fits(mid)) high = mid;
    else low = mid;
  }
  return history.slice(high);
}
