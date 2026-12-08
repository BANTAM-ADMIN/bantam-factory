import fs from "node:fs";
import path from "node:path";
import { validateArgs } from "../../mcp/schema.js";
import { projectFiles, sitePath } from "./files.js";

export const checkFile = "blender-checks.json";
const pair = items => ({ type: "array", items, minItems: 2, maxItems: 2 });
const fields = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const objects = pair({ type: "string", minLength: 1, maxLength: 96 });
const point = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
const feature = fields({ vertexGroup: { type: "string", minLength: 1, maxLength: 96 } });
const formats = {
  surfaces: fields({ type: { enum: ["surfaces"] }, objects }),
  anchor: fields({ type: { enum: ["anchor"] }, objects, points: pair({ type: ["array", "object"] }), tolerance: { type: "number", minimum: 0 } }),
};

export function readBlenderChecks(site) {
  const file = path.join(site, checkFile);
  if (!fs.existsSync(file)) return null;
  if (fs.statSync(file).size > 16384) throw Error(checkFile + " exceeds 16 KiB");
  const spec = JSON.parse(fs.readFileSync(file, "utf8"));
  const schema = fields({
    mode: { enum: ["repair", "review"] },
    stage: { enum: ["scene", "cloth"] },
    entry: { type: "string", minLength: 1, maxLength: 240 },
    frames: pair({ type: "integer", minimum: -100000, maximum: 100000 }),
    checks: { type: "array", minItems: 1, maxItems: 8, items: { type: "object" } },
  }, ["mode", "stage", "frames", "checks"]);
  const error = validateArgs(schema, spec, checkFile);
  if (error) throw Error(error);
  if (spec.entry !== undefined) {
    sitePath(site, spec.entry);
    if (!/\.(py|blend)$/.test(spec.entry)) throw Error("Blender entry must be a .py or .blend project file");
  }
  const [start, end] = spec.frames;
  if (end < start || end - start >= 480) throw Error(checkFile + " requires 1–480 consecutive frames");
  for (const [i, check] of spec.checks.entries()) {
    if (!Object.hasOwn(formats, check.type)) throw Error("Unknown Blender check type at index " + i);
    const issue = validateArgs(formats[check.type], check, checkFile + ".checks[" + i + "]");
    if (issue) throw Error(issue);
    if (check.type === "anchor") {
      if (!Number.isFinite(check.tolerance)) throw Error("Blender anchor tolerance must be finite");
      for (const [index, value] of check.points.entries()) {
        const label = `${checkFile}.checks[${i}].points[${index}]`;
        const problem = validateArgs(Array.isArray(value) ? point : feature, value, label);
        if (problem) throw Error(problem);
        if (Array.isArray(value) && !value.every(Number.isFinite)) throw Error(label + " must be finite");
      }
    }
  }
  return spec;
}

export function repairEntry(site, spec) {
  if (spec?.mode !== "repair" || spec.stage !== "scene") return null;
  if (spec.entry) return spec.entry;
  const names = projectFiles(site);
  if (names.includes("main.py")) return "main.py";
  const blends = names.filter(name => name.endsWith(".blend"));
  return blends.length === 1 ? blends[0] : null;
}

export class BlenderReview {
  constructor(spec) {
    this.spec = spec;
    this.current = null;
    this.best = null;
  }

  record(blend, results) {
    const failed = results.filter(r => r.failedFrames > 0);
    this.current = { blend, results };
    const score = [failed.length, failed.reduce((n, r) => n + r.failedFrames, 0)];
    const previous = this.best?.score;
    if (!previous || score[0] < previous[0] || (score[0] === previous[0] && score[1] <= previous[1]))
      this.best = { blend, score };
  }

  finishIssue() {
    if (!this.current) return "Run the requested Blender checks on the current revision before finishing.";
    if (this.spec.mode === "repair" && this.current.results.some(r => r.failedFrames))
      return "The current Blender revision still fails its requested checks. Repair the source and rerender, or report blocked.";
    return null;
  }

  context() {
    const current = this.current && {
      blend: this.current.blend,
      results: this.current.results.map(result => ({
        ...result, ranges: result.ranges.slice(0, 8),
        ...(result.ranges.length > 8 && { totalRanges: result.ranges.length }),
      })),
    };
    return { spec: this.spec, current, best: this.best };
  }
}
