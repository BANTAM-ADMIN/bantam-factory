import { JSON_STRING_CHARACTER_RULES } from "./grammar.js";

const writeHead = /^[ \t\r\n]*\{[ \t\r\n]*"a"[ \t\r\n]*:[ \t\r\n]*"write_file"[ \t\r\n]*,[ \t\r\n]*"p"[ \t\r\n]*:[ \t\r\n]*"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"[ \t\r\n]*,[ \t\r\n]*"content"[ \t\r\n]*:[ \t\r\n]*"/;

const closeObject = String.raw`[ \t\r\n]* "}"`;
const afterStringGrammar = 'root ::= ' + closeObject;

// llama.cpp starts the grammar at the next generated token. Only the suffix
// is sampled; the path and all previously generated file bytes stay fixed.
export function writeFileContinuationGrammar(raw) {
  if (typeof raw !== "string") return null;
  const head = writeHead.exec(raw);
  if (!head) return null;
  const unit = /[^"\\\x00-\x1f]+|\\(?:["\\/bfnrt]|u[\da-fA-F]{4})/y;
  let offset = head[0].length;
  unit.lastIndex = offset;
  while (unit.exec(raw)) offset = unit.lastIndex;
  const tail = raw.slice(offset);
  if (/^"[ \t\r\n]*$/.test(tail)) return afterStringGrammar;

  let first = "";
  if (tail === "\\") first = "escape ";
  else if (/^\\u[\da-fA-F]{0,3}$/.test(tail)) first = "hex ".repeat(4 - (tail.length - 2));
  else if (tail !== "") return null;
  return 'root ::= ' + first + String.raw`schar* "\"" ` + closeObject + "\n" + JSON_STRING_CHARACTER_RULES;
}

export function resumableWriteFilePrefix(raw) {
  const grammar = writeFileContinuationGrammar(raw);
  return grammar && grammar !== afterStringGrammar ? raw : null;
}

export function canResumeWriteFile(model) {
  // These transports accept a raw prompt ending inside an assistant message.
  // Chat and Codex transports may re-render the assistant message or enforce a
  // fresh JSON schema, so their existing smaller-action recovery remains.
  return !model?.codex && !model?.codexBacked && !model?.chatDialect
    && !model?.deepseek && model?.chatTransportReady !== true;
}
