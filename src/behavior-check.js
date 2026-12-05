// The procedure comes from the public request alone. The resulting observation
// is a diagnostic: only the caller's configured verifier controls its own verdict.
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { CHATML_TEMPLATE, directAnswerPrefill } from "./profiles.js";
import { runShellProcess } from "./executor.js";

const interpreters = new Map([["python", "python3 -B -"], ["javascript", "node -"], ["shell", "sh -s"]]);
const schema = { type: "object", additionalProperties: false, required: ["reference", "language", "program"],
  properties: { reference: { type: "integer", minimum: 0 }, language: { type: "string", enum: [...interpreters.keys()] },
    program: { type: "string", maxLength: 6000 } } };
const grammar = String.raw`root ::= "{" ws "\"reference\"" ws ":" ws index ws "," ws "\"language\"" ws ":" ws language ws "," ws "\"program\"" ws ":" ws "\"" char* "\"" ws "}"
index ::= "0" | [1-9] [0-9]{0,3}
language ::= "\"python\"" | "\"javascript\"" | "\"shell\""
char ::= [^"\\\x00-\x1f] | "\\" (["\\/bfnrt] | "u" [0-9a-fA-F]{4})
ws ::= [ \t\r\n]*`;
const instruction = [
  "Design one small, discriminating black-box check from the public request. Use the public requirements as the authority for expected behavior. A review may also include the current source and a previously executed check as evidence.",
  "Select the index of the public requirement you exercise. Write the check itself as a program on stdin. It starts in the real read-only workspace, also available as SUBJECT_ROOT. Use workspace-relative paths. Child processes inherit that root. Never guess an absolute project path.",
  "Test a callable or executable through its public interface with a deterministic input. For a static deliverable read the actual submitted file and original inputs, without constructing a substitute workspace or implementation.",
  "Combine interacting requirements in the same example. Apply the named trigger through the public interface. Observe the final effect after intermediate steps complete. Cover the required behaviors together where practical. Choose a discriminating observation: make an operation cross an actual intermediate checkpoint before recording its final effect. An implementation that starts work and abandons it should look different from one that finishes. Exercise interacting conditions in the same run. Choose cases on either side of a stated boundary.",
  "Derive expected results independently of the candidate. Preserve source values and types. An illustrative placeholder alone does not constrain real data. Accept all outcomes the request leaves unspecified. Avoid assumptions about error handling, return values, ordering, or formatting. Do not prescribe a solution.",
  "Print a final JSON object with a checks array. Each check has name, expected, and observed. Expected and observed must be the same named measurement in the same units, each a JSON scalar (number, string, boolean or null). Put any descriptive context outside the measurements. For a structured result, use separate checks for concrete fields or effects. Compute expected before running the candidate, from a controlled input or an independent reading of original files. Compute observed by actually invoking the candidate or reading its deliverable. Do not report a single verdict for the whole trial. The controller compares each pair. A broken helper yields no observation. Use exit 77 for an unsupported fixture. No network or installs. The workspace is read-only, and /tmp is writable.",
  "If no defensible check is possible return an empty program. Return only JSON with reference (integer index), language (python, javascript, shell), and program."
].join(" ");

export async function designBehaviorCheck({ model, task, verificationScript, documents = [], repair = null, review = null, signal }) {
  const contract = [task, ...documents.map(d => d.text)].join("\n").slice(0, 18000);
  const requirements = contract.split(/\n+|(?<=[.!?])\s+(?=[A-Z`])/).map(line => line.trim()).filter(Boolean);
  const references = requirements.map((text, index) => ({ index, text }));
  const template = model.template ?? CHATML_TEMPLATE;
  const prompt = template.open("system") + instruction + "\n" + template.close + template.open("user")
    + JSON.stringify({ publicRequirements: references, configuredSmokeCheck: verificationScript, ...(review ? { review, direction: "Independently challenge the previous measurement. Identify a plausible behavior of the current source which that measurement cannot distinguish from the complete public requirement. Measure an observable difference with a small test through the real public interface. If there is no additional defensible case, return an empty program." } : {}), ...(repair ? { previousProcedure: repair.command, diagnostic: repair.output, direction: "The procedure did not produce comparable data. Repair the measurement, preserving the public requirement and the independent expectation. If the candidate itself raises unexpectedly, capture its actual error as observed data. Never substitute a different candidate or change expected to agree with a failure." } : {}) }) + "\n" + template.close
    + directAnswerPrefill(template, model.thinkMarkers ?? model.profile?.think, "\n");
  const deadline = AbortSignal.timeout(60000);
  try {
    const response = await model.complete(prompt, { grammar, jsonSchema: schema, nPredict: 2200, temperature: 0.2,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    const data = JSON.parse(String(response.content).trim());
    if (response.stoppedLimit) return { status: "unavailable", reason: "Test design reached its output token limit." };
    if (!Number.isSafeInteger(data.reference) || data.reference < 0 || data.reference >= requirements.length) {
      return { status: "unavailable", reason: "Test design selected an unknown public requirement." };
    }
    if (!interpreters.has(data.language) || typeof data.program !== "string" || !data.program.trim()
        || data.program.length > 6000 || data.program.includes("\0")) {
      return { status: "unavailable", reason: "No complete executable procedure was supplied." };
    }
    const delimiter = "BANTAM_" + createHash("sha256").update(data.program).digest("hex").slice(0, 24);
    const command = 'export SUBJECT_ROOT="$PWD" PYTHONPATH="$PWD${PYTHONPATH:+:$PYTHONPATH}" NODE_PATH="$PWD${NODE_PATH:+:$NODE_PATH}"'
      + `\n${interpreters.get(data.language)} <<'${delimiter}'\n${data.program}\n${delimiter}`;
    return { status: "proposed", requirement: requirements[data.reference], command, tokens: response.tokens };
  } catch (error) {
    signal?.throwIfAborted();
    return { status: "unavailable", reason: String(error.message).slice(0, 240) };
  }
}

export async function executeBehaviorCheck(plan, workspace, { signal, dockerImage, processRunner } = {}) {
  try {
    const r = await runShellProcess(workspace, plan.command, {
      signal, dockerImage, processRunner, shellSandbox: "docker", shellNetwork: false, workspaceReadOnly: true, pipefail: true, timeoutMs: 12000,
    });
    signal?.throwIfAborted();
    const output = [r.stdout, r.stderr].filter(Boolean).join("\n").slice(-1600);
    const incomplete = r.aborted || r.timedOut || r.bufferExceeded || r.error || r.signal || !Number.isInteger(r.code);
    if (incomplete || r.code !== 0) {
      return { status: "unverified", exitCode: r.code, timedOut: Boolean(r.timedOut),
        needsDiagnostic: !incomplete && ![77, 125, 126, 127].includes(r.code), output };
    }
    const line = String(r.stdout ?? "").trimEnd().split("\n").at(-1);
    let values;
    try { if (line && line.length <= 12000) values = JSON.parse(line); } catch { /* No structured observation. */ }
    const scalar = x => x === null || ["boolean", "number", "string"].includes(typeof x);
    const checks = values?.checks;
    if (!Array.isArray(checks) || checks.length < 1 || checks.length > 100
        || !checks.every(c => c && typeof c.name === "string" && c.name.trim() && c.name.length <= 200 && scalar(c.expected) && scalar(c.observed))) {
      return { status: "unverified", exitCode: r.code, needsDiagnostic: true, output,
        reason: "The program did not return comparable named scalar observations." };
    }
    const differences = checks.filter(c => !isDeepStrictEqual(c.expected, c.observed));
    return { status: differences.length ? "failed" : "passed", exitCode: r.code,
      checks: checks.length, mismatchCount: differences.length, differences: differences.slice(0, 4),
      output: JSON.stringify(differences.length ? differences.slice(0, 4) : checks.slice(0, 4)).slice(0, 1500) };

  } catch (error) {
    signal?.throwIfAborted();
    return { status: "unverified", output: String(error.message).slice(0, 240) };
  }
}

export function formatBehaviorCheck(plan, result) {
  return `[independent behavior check] A separate test designer quoted this public requirement: ${JSON.stringify(plan.requirement)}. Outcome on this revision: ${result.status} (exit ${result.exitCode ?? "unknown"}). ${result.reason ?? ""}\nCommand:\n${plan.command}\nObserved:\n${result.output || "(no output)"}\nInterpret the observation against the original requirement. The procedure and its expectations are proposals, and a pass covers only this example.`;
}
