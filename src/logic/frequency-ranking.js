import { shellSegments, splitShellWords } from "../shell-lex.js";
import { verificationShellStatusRisk } from "../verification-command.js";

// This classifier never grants execution authority. It is shared by the
// executor, which preserves stage failures, and the post-run search check.
export function frequencyRankingKind(input) {
  let program = String(input ?? "").trim();
  // Ignore whole introductory comment lines, never shell code or a second
  // statement. Keep the original command intact for execution and its record.
  while (program.startsWith("#")) {
    const end = program.indexOf("\n");
    if (end < 0 || program[end - 1] === "\\") return false;
    program = program.slice(end + 1).trimStart();
  }
  if (!program || /<<|`|\$\(/.test(program)) return false;
  // A simple successful directory change cannot mask a failure in the pipeline.
  const command = program.replace(/^cd\s+[\w./-]+\s*&&\s+/, "");
  if (verificationShellStatusRisk(command, { pipefail: true })) return false;
  const ops = shellSegments(command).map(splitShellWords);
  if (ops.length === 1) {
    const [tool, body, file] = ops[0];
    return /^(?:[gm]?awk)$/.test(tool) && Boolean(file) && !file.startsWith("-")
      && /\w+\[[^\]]+\]\s*(?:\+\+|\+=)/.test(body)
      && /\bEND\s*\{[\s\S]*\bfor\s*\(\s*\w+\s+in\s+\w+\s*\)/.test(body) ? "awk" : false;
  }
  if (/&&/.test(command)
      || ops.some(([op]) => !/^(?:cat|grep|rg|sed|cut|tr|[gm]?awk|sort|uniq|head|tail)$/.test(op))) return false;
  const i = ops.findIndex(([op, flag]) => op === "uniq" && /^(-c|--count)$/.test(flag));
  return i > 0 && ops[i - 1][0] === "sort" && ops[i + 1]?.[0] === "sort"
    && ops[i + 1].slice(1).some(arg => /^(-[a-zA-Z]*n[a-zA-Z]*|-k[\d,]+[a-zA-Z]*n[a-zA-Z]*|--numeric-sort)$/.test(arg)) ? "pipeline" : false;
}
