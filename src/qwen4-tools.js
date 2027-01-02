// Translate the existing, turn-specific Bantam protocol at the llama.cpp boundary.
// Execution, validation, edit scope and verification remain owned by the agent.
import { examplesTool, pythonExampleCommand } from './logic/python-examples.js';
import { compareCalls, recordCalls, sampleTool, sampleCommand, sampleName } from './logic/python-call-samples.js';
import { createHash } from 'node:crypto';
import { actionDefinition, actionDefinitionsInGroup, INSPECT_MAX_OPS } from './action-protocol.js';
import { decomposeRenderedPrompt } from './chat-transport.js';
import { clipText } from './clip.js';

function fieldName(key, verb) {
  if (key === 'p') return 'path';
  if (key === 'c') return 'command';
  if (key === 'q') return verb === 'search' ? 'pattern' : 'query';
  return key;
}

function parameters(fields, verb, allowed) {
  const properties = {}, required = [];
  for (const field of fields) {
    const name = fieldName(field.key, verb);
    let schema;
    if (field.type === 'actionArray') {
      const variants = actionDefinitionsInGroup(field.group).filter(d => allowed.includes(d.verb)).map(d => {
        const variant = parameters(d.fields, d.verb, allowed);
        return { ...variant, properties: { action: { const: d.verb, type: 'string' }, ...variant.properties }, required: ['action', ...variant.required] };
      });
      schema = { type: 'array', minItems: field.minItems, maxItems: field.maxItems, items: { anyOf: variants } };
    } else if (field.type === 'recordArray') {
      schema = { type: 'array', minItems: field.minItems, maxItems: field.maxItems, items: parameters(field.fields, verb, allowed) };
    } else {
      schema = field.type === 'positiveInteger' ? { type: 'integer', minimum: 1 }
        : { type: 'string', ...(field.allowEmpty ? {} : { minLength: 1 }) };
      if (verb === 'shell' && field.key === 'c') {
        schema.description = 'Already at the workspace root. Run commands directly with relative paths. Do not start with cd to an absolute path.';
        if (allowed.includes('read_file')) schema.description += ' Use read_file for previews, not cat or head.';
        if (allowed.includes('search')) schema.description += ' Use search for locations. For exact counts or rankings, run one complete calculation with Python or awk.';
      }
      if (verb === 'list_dir' && field.key === 'p') schema.description = 'Use "." to list the workspace root.';
    }
    properties[name] = schema;
    if (!field.optional) required.push(name);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

function translateFields(fields, source, verb, toNative) {
  const translated = {};
  for (const field of fields) {
    const name = fieldName(field.key, verb);
    const value = source[toNative ? field.key : name];
    if (value === undefined) continue;
    let result = !toNative && verb === 'list_dir' && field.key === 'p' && value === '' ? '.' : value;
    if (Array.isArray(value) && field.type === 'recordArray') {
      result = value.map(record => translateFields(field.fields, record, verb, toNative));
    } else if (Array.isArray(value) && field.type === 'actionArray') {
      result = value.map(record => {
        const subverb = record[toNative ? 'a' : 'action'];
        const definition = actionDefinition(subverb);
        return { [toNative ? 'action' : 'a']: subverb, ...(definition ? translateFields(definition.fields, record, subverb, toNative) : {}) };
      });
    }
    translated[toNative ? name : field.key] = result;
  }
  return translated;
}

// The rendered observation may have lost the middle of a long generated
// command. Only shorten it if the entire result is still present in the tail,
// and clipping the exact recorded command and that result reproduces it.
// This never changes the shell log or interprets the command's outcome.
function checkerObservation(content, command, name = 'check_python_examples') {
  const open = '<observation>\n';
  const prefix = '$ ' + command + '\n';
  const label = open + '$ ' + name + '\n';
  if (content.startsWith(open + prefix)) return label + content.slice(open.length + prefix.length);
  if (!content.startsWith(open)) return content;
  const end = content.lastIndexOf('\n</observation>');
  if (end < open.length) return content;
  const body = content.slice(open.length, end);
  const mark = /\n\.\.\. \[(\d+) chars clipped\] \.\.\.\n/.exec(body);
  if (!mark || mark.index >= prefix.length) return content;
  const tail = body.slice(mark.index + mark[0].length);
  const remainingEcho = prefix.length - mark.index - Number(mark[1]);
  if (remainingEcho < 0 || remainingEcho > tail.length) return content;
  const result = tail.slice(remainingEcho);
  if (clipText(prefix + result) !== body) return content;
  return label + result + content.slice(end);
}

// Only suggest a reporting format after an unambiguous, complete batch.
// The rule is fixed. Neither file text nor shell output becomes an instruction.
// The agent still decides what is left to test and its done gates still run.
function completeExampleBatch(receipt, action, observations) {
  if (!receipt.examplesOffered || action.a !== 'shell' || observations.length !== 1
      || receipt.message.tool_calls[0].function.name !== 'check_python_examples') return false;
  const match = /^<observation>\n\$ check_python_examples\n(?:cwd: [^\n]+\nsandbox: [^\n]+|\[shell metadata unchanged: [^\n]+\])\nexit 0\nChecked (\d+) literal examples in (\d+) edited modules\. Skipped 0 unsupported calls\.\nThe parameterized check passed for these examples\.[^\n]*\n+<\/observation>\s*$/.exec(observations[0].content);
  return Boolean(match && Number(match[2]) > 1 && Number(match[1]) >= Number(match[2]));
}

// Keep the original request at user priority, and only repeat a short task
// that survived prompt sanitization verbatim. Never parse a task out of a
// tool result, contract, or the workspace listing.
function originalExampleRequest(messages, task) {
  if (typeof task !== 'string' || !task.trim() || task.length > 2000) return null;
  const users = messages.filter(m => m.role === 'user');
  const text = 'Task: ' + task;
  if (users.length !== 1 || (users[0].content !== text && !users[0].content.startsWith(text + '\n\n'))) return null;
  return { role: 'user', content: 'Check the request below for remaining requirements. Keep the final response concise and put the entire answer in done.summary. Respect the requested format and details. Do not repeat completed edits.\n\n' + text };
}

// The executor labels each read in an inspect batch. Reattach only uniquely
// identified sections. A clipped or ambiguous batch keeps its aggregate receipt.
function nativeObservations({ message, examplesOffered }, action, content, allowed) {
  const calls = message.tool_calls;
  if (calls.length === 1) {
    // The runner's source is part of the persisted shell record. Only elide
    // that exact echo in the model view for the built-in Python checkers.
    // Preserve the cwd, status, skipped cases, output and any failure detail.
    const name = calls[0].function?.name;
    if (['check_python_examples', recordCalls, compareCalls].includes(name) && action.a === 'shell' && action.c) {
      content = checkerObservation(content, action.c, name);
    }
    // Remember capability at the time of this call, never infer it from
    // project text or from a different turn's tool list. A single menu can
    // otherwise be several edit batches away from the point of verification.
    const canCheck = examplesOffered && allowed?.includes('check_python_examples') && allowed.includes('shell');
    if (canCheck && action.a === 'shell' && calls[0].function?.name === 'shell'
        && /^(?:cd[ \t]+[-\w./]+[ \t]*&&[ \t]*)?python3?[ \t]+-c[ \t]/.test(action.c)) {
      // Preserve the entire failure. A failed check never becomes a success
      // or an implicit retry. NameError can also come from the edited code.
      const rejected = /^<observation>\nERROR: shell already runs in workspace:/.test(content);
      const echo = '<observation>\n$ ' + action.c + '\n';
      const missing = content.startsWith(echo)
        && /\nexit [1-9]\d*\n[\s\S]*\nNameError: name ['"][^'"\n]+['"] is not defined\b/.test(content.slice(echo.length));
      if (rejected || missing) {
        content = content.replace(/\n<\/observation>(\s*)$/, '\n[verification] For documented cases, check_python_examples loads the edited modules directly. Each shell starts a fresh process. Include any imports needed by a custom check.\n</observation>$1');
      }
    }
    if (canCheck && action.a === 'patch' && calls[0].function?.name === 'patch'
        && /^<observation>\npatched \d+ edits? across \d+ files?: /.test(content)
        && Array.isArray(action.edits) && action.edits.some(e => typeof e?.p === 'string' && e.p.endsWith('.py'))) {
      content = content.replace(/\n<\/observation>(\s*)$/, '\n[verification] When the edits are complete, use check_python_examples once for all edited modules.\n</observation>$1');
    }
    return [{role:'tool', tool_call_id:calls[0].id, content}];
  }
  if (action.a !== 'inspect' || action.ops.length !== calls.length) return null;
  const envelope = /^\s*<observation>\n([\s\S]*)\n<\/observation>\s*$/.exec(content);
  if (!envelope) return null;
  const text = envelope[1];
  const starts = [];
  for (const [i, op] of action.ops.entries()) {
    const header = '# ' + (i + 1) + ' ' + JSON.stringify(op) + '\n';
    const at = text.indexOf(header);
    if ((i === 0 ? at !== 0 : at <= starts[i - 1] || text[at - 1] !== '\n') || at !== text.lastIndexOf(header)) return null;
    starts.push(at);
  }
  return calls.map((call, i) => ({role: 'tool', tool_call_id: call.id,
    content: '<observation>\n' + text.slice(starts[i], starts[i + 1] ?? text.length).trimEnd() + '\n</observation>'}));
}

export function qwen4ToolMessages(prompt, allowed) {
  return qwen4ToolConversation(prompt, allowed).messages;
}

export function qwen4ToolConversation(prompt, allowed, history, menu, sharedMenu = false, fileMode = null, directReply = false) {
  const rendered = decomposeRenderedPrompt(prompt);
  if (!rendered) throw new Error('Qwen4 native tools require a structured Bantam prompt');
  const messages = [];
  let lastMenu;
  function appendMenu(text) {
    if (!text || text === lastMenu) return;
    // Only the initial, server-rendered schema is eligible. Later policies stay
    // beside their turns. Never promote an assignment or a tool observation.
    // Prior plain chat replies do not change the initial tool list.
    if (sharedMenu && !lastMenu && !messages.some(m => m.role === 'tool'
        || (m.role === 'assistant' && (!directReply || m.tool_calls)))) {
      if (messages[0]?.role === 'system') messages[0].content += '\n\n' + text;
      else messages.unshift({ role: 'system', content: text });
    } else messages.push({ role: 'system', content: text });
    lastMenu = text;
  }
  // A compaction or rewritten prefix invalidates its receipts. Hash the unmodified
  // Bantam turns so this lookup also works when the server's tool IDs are opaque.
  const digest = history ? createHash('sha256') : null;
  const prefixes = digest && rendered.messages.map(message => {
    const key = message.role === 'assistant' ? digest.copy().digest('hex') : null;
    digest.update(JSON.stringify(message));
    return key;
  });
  for (let i = 0; i < rendered.messages.length; i++) {
    const { role, content } = rendered.messages[i];
    // The server's template inserts the effort message once, from the request settings.
    if (i === 0 && role === 'system' && /^Reasoning effort is set to (off|high)\.$/.test(content.trim())) continue;
    if (role !== 'assistant') { messages.push({ role, content }); continue; }
    const answer = content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, '');
    const next = rendered.messages[i + 1];
    let action;
    try { action = JSON.parse(answer); } catch { /* A rejected draft is plain assistant history. */ }
    const definition = action && actionDefinition(action.a);
    if (!definition || next?.role !== 'user' || !next.content.trimStart().startsWith('<observation>')) {
      messages.push({ role, content: answer });
      continue;
    }
    const receipt = prefixes && history.get(prefixes[i]);
    if (receipt && receipt.action === JSON.stringify(action)) {
      const observations = nativeObservations(receipt, action, next.content, allowed);
      if (observations) {
        if (menu) appendMenu(receipt.menu);
        messages.push(receipt.message, ...observations);
        // A past example check must not steer a later request. System
        // reminders are static. Never promote a task or project text.
        if (i + 2 === rendered.messages.length && completeExampleBatch(receipt, action, observations)) {
          if (receipt.exampleReply === 'counts') {
            messages.push({ role: 'system', content: 'Unless the user asks for details, return a minimal done.summary using just the file count and verified test results. Use this format and stop: "<file count> files edited. <test count> examples passed. <number skipped> skipped." Report any issues and finish all required checks.' });
          } else if (receipt.exampleReply === 'requested') {
            messages.push(originalExampleRequest(messages, receipt.exampleTask)
              ?? { role: 'system', content: 'Recheck the original user request. Finish any remaining work and required tests. Follow the requested answer format exactly. Include every requested detail and explanation in done.summary.' });
          }
        }
        i++;
        continue;
      }
    }
    const id = 'call_bantam_' + i;
    // The second half of a requested pair is an actual command with no
    // model receipt. Replay the exact built-in operation in native form.
    if (action.a === 'shell' && next.content.startsWith('<observation>\n$ ' + compareCalls + '\n')
        && sampleName(action.c) === compareCalls) {
      messages.push({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function',
        function: { name: compareCalls, arguments: '{}' } }] });
      messages.push({ role: 'tool', tool_call_id: id, content: next.content });
      i++;
      continue;
    }
    const args = translateFields(definition.fields, action, action.a, true);
    // Slimmed history can carry a pointer to the authoritative open-file panel.
    if (action.note) args.note = action.note;
    messages.push({ role, content: '', tool_calls: [{ id, type: 'function', function: { name: action.a, arguments: JSON.stringify(args) } }] });
    messages.push({ role: 'tool', tool_call_id: id, content: next.content });
    i++;
  }
  if (menu) appendMenu(menu);
  else if (allowed) {
    const rule = qwen4SelectionRule(allowed, fileMode, directReply);
    if (messages[0]?.role === 'system') messages[0].content += "\n\n" + rule;
    else messages.unshift({role:'system', content:rule});
  }
  return { messages, prefix: digest?.digest('hex') };
}

function plainAnswer(allowed, directReply) {
  return directReply && allowed.includes("respond") && !allowed.includes("done");
}

function qwen4SelectionRule(allowed, fileMode, directReply) {
  const instructions = [plainAnswer(allowed, directReply)
    ? "Answer directly in plain text. If you need a tool, call one function instead and wait for its result."
    : "Select one top-level function per turn, then wait for its observation."];
  if (fileMode && allowed.includes("parallel_files")) {
    return "Use parallel_files now in " + fileMode + " mode for all independent targets (up to 16). "
      + "This reads each target and its tests concurrently before any edit. Set reference once to the shared check file "
      + "or matching test directory shown in the workspace, when available. Workers already have the original request.";
  }
  const reads = actionDefinitionsInGroup('readOnly').map(d => d.verb).filter(verb => allowed.includes(verb));
  if (allowed.includes('parallel_files'))
    instructions.push(allowed.includes('apply_drafts')
      ? "Handle small changes plus their tests yourself. For independent files, queue all paths (up to 16) in one parallel_files call. For fixes or creation start with mode=draft. For questions use mode=review."
      : "For independent files use parallel_files in review mode only.");
  else if (allowed.includes('delegate'))
    instructions.push("For independent tasks, use delegate first. After the reports arrive, check them and finish the work yourself.");
  else if (allowed.includes('read_files') && permitsList(allowed))
    instructions.push('Use read_files with up to ' + fileListLimit + ' paths for each group of small files. Use inspect for mixed operations.');
  else if (allowed.includes('inspect') && reads.length)
    instructions.push("For independent reads, call inspect once with ops drawn from: " + reads.join(", ") + ".");
  if (allowed.includes('patch') && allowed.includes('replace') && !fileMode && allowed.includes('check_python_examples'))
    instructions.push("Batch independent replacements in one patch of up to 16 edits. Use short, unique original text in each file.");
  if (allowed.includes('check_python_examples') && allowed.includes('shell'))
    instructions.push("After all edits, call check_python_examples once for the documented cases. Run any required suite too. Summarize the outcome briefly.");
  if (allowed.includes('shell') && allowed.includes(recordCalls))
    instructions.push("For a pure integer or boolean function on a list of integers or integer tuples, use sample_integer_function once if safe. Preserve traversal and all original predicates, even when replacing the algorithm. Edit immediately after the sample.");
  if (allowed.includes('shell') && allowed.includes(compareCalls))
    instructions.push("Use compare_integer_function if the edit has no paired result yet. On a mismatch, keep the faster algorithm and fix only the failing paths with replace. On a match, the Python check is complete. Finish briefly after any other required tests. Do not recreate the original or repeat timing unless asked.");
  if (allowed.includes('query')) instructions.push("Call query on its own turn.");
  if (allowed.includes('parallel_files') && allowed.includes('shell'))
    instructions.push("Run the requested check directly in the workspace. Omit cd.");
  if (allowed.includes('apply_drafts')) instructions.push("Check proposals and use apply_drafts with at most eight accepted IDs per call. Use none if all are unsuitable.");
  else if (allowed.includes('write_batch')) instructions.push("Use one write_batch call to create several files.");
  return instructions.join(" ");
}

// Use the server's own formatting and confirm that it can suppress the early
// copy. Other OpenAI-compatible servers continue receiving ordinary native tools.
export async function qwen4TurnMenu(endpoint, verbs, cache, lean = false, focusJs = false, append = false, fileMode = null, directReply = false) {
  if (cache.unsupported) return null;
  const key = JSON.stringify([endpoint, verbs, lean, focusJs, append, fileMode, directReply]);
  if (cache.has(key)) return cache.get(key);
  cache.pending ??= new Map();
  if (cache.pending.has(key)) return cache.pending.get(key);
  const request = renderMenu(endpoint, verbs, cache, key, lean, focusJs, append, fileMode, directReply);
  cache.pending.set(key, request);
  try { return await request; }
  finally { cache.pending.delete(key); }
}

async function renderMenu(endpoint, verbs, cache, key, lean, focusJs, append, fileMode, directReply) {
  const payload = { messages: [{role: 'user', content: 'OK'}], tools: qwen4Tools(verbs, lean, focusJs, append, fileMode, directReply) };
  async function render(kwargs) {
    const response = await fetch(endpoint + '/apply-template', {method: 'POST',
      headers: {'Content-Type': 'application/json'}, signal: AbortSignal.timeout(1500),
      body: JSON.stringify({...payload, chat_template_kwargs: kwargs})});
    if (!response.ok) throw new Error('Template rendering unavailable');
    return (await response.json()).prompt;
  }
  try {
    const normal = await render({});
    const match = normal.match(/(# Tools\n[\s\S]*?<\/tools>[\s\S]*?)<\|im_end\|>/);
    if (!match || (!cache.size && (await render({tools: []})).includes('<tools>'))) {
      cache.unsupported = true;
      return null;
    }
    const menu = match[1] + '\n\nThis is the current function list. ' + qwen4SelectionRule(verbs, fileMode, directReply);
    cache.set(key, menu);
    return menu;
  } catch {
    cache.unsupported = true;
    return null;
  }
}

// Compact spelling for a list of independent whole-file reads. The parser,
// executor and read ledger still see the original inspect operations.
const fileListLimit = Math.min(6, INSPECT_MAX_OPS);
const fileListTool = {
  type:'function', function:{
    name:'read_files', description:'Read several small text files in the workspace. Supply the paths once, in order.',
    parameters:{ type:'object', required:['paths'], additionalProperties:false, properties:{
      paths:{ type:'array', minItems:1, maxItems:fileListLimit, items:{type:'string',minLength:1} },
    }},
  },
};
const permitsList = verbs => verbs.includes('inspect') && verbs.includes('read_file');

export function qwen4Tools(allowed, lean = false, focusJs = false, append = false, fileMode = null, directReply = false) {
  if (append) return !focusJs && allowed.includes('replace') ? [{ type: 'function', function: {
    name: 'append_javascript',
    description: 'Add JavaScript to the end of your assigned module. Supply only the additional code for the new request. Keep existing definitions in place. The supervisor checks the combined file.',
    parameters: { type: 'object', properties: { code: { type: 'string', minLength: 1, maxLength: 8192 } },
      required: ['code'], additionalProperties: false },
  }}] : [];
  if (focusJs) return allowed.includes('shell') ? [{ type: 'function', function: {
    name: 'check_javascript',
    description: 'Run one standalone Node.js module in the project sandbox. Use import assert from "node:assert/strict" and import the implementation. Exercise required behaviors and edge cases with explicit public-contract assertions. Supply only JavaScript, without shell syntax or fences. The project test runs separately.',
    parameters: { type: 'object', properties: { code: { type: 'string', minLength: 1, maxLength: 16000 } },
      required: ['code'], additionalProperties: false },
  }}] : [];
  const canInspect = actionDefinitionsInGroup('readOnly').some(definition => allowed.includes(definition.verb));
  const plain = plainAnswer(allowed, directReply);
  return allowed.filter(verb => (verb !== 'inspect' || canInspect)
    && (!plain || verb !== 'respond')
    && (verb !== 'read_files' || permitsList(allowed))
    && (!['check_python_examples', recordCalls, compareCalls].includes(verb) || allowed.includes('shell'))).map(verb => {
    if (verb === 'read_files') return fileListTool;
    if (verb === 'check_python_examples') return examplesTool;
    if (verb === recordCalls || verb === compareCalls) return sampleTool(verb);
    const definition = actionDefinition(verb);
    // A correction bundle is optional and only useful during repair. Keep
    // the original schema for recovery, including nested assertion evidence.
    const fields = lean ? definition.fields.filter(f => !(f.key === 'repair' && f.optional)) : definition.fields;
    const schema = parameters(fields, verb, allowed);
    if (fileMode && verb === "parallel_files") schema.properties.mode = { type: "string", enum: [fileMode] };
    const description = fileMode && verb === "read_file"
      ? "Read a shared contract only if needed to identify the assignments. Use parallel_files for the targets and their tests."
      : definition.prompt.help.trim();
    return { type: 'function', function: { name: verb, description, parameters: schema } };
  });
}

// A single, bare text preview is already expressible as a native read.
// Normalize before validation so the actual read, file scope and receipt
// go through the same path as read_file. Never interpret a command line.
function previewAction(command) {
  if (typeof command !== 'string' || command.length > 1024) return null;
  const hit = /^(?:cat|head(?:[ \t]+-(?:n[ \t]*)?([1-9][0-9]{0,2}))?)[ \t]+((?:\.\/)?[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*)$/.exec(command);
  if (!hit) return null;
  const read = { a:'read_file', p:hit[2] };
  if (command.startsWith('cat')) return read;
  const limit = Number(hit[1] ?? 10);
  return limit <= 200 ? { ...read, start:1, limit } : null;
}

export function qwen4ToolAction(data, allowed, focusJs = false, append = null, examples = null, sample = null) {
  const message = data.choices?.[0]?.message;
  if (data.choices?.[0]?.finish_reason === 'length') return '';
  const calls = message?.tool_calls ?? [];
  if (!Array.isArray(calls)) return '';
  // This is only a shorter wire format for replace. The entire previous
  // version must match. No change to the executor or its action vocabulary.
  if (append) {
    if (focusJs || calls.length !== 1 || !allowed.includes('replace')
        || calls[0]?.function?.name !== 'append_javascript') return '';
    let args = calls[0].function.arguments;
    try { if (typeof args === 'string') args = JSON.parse(args); } catch { return ''; }
    if (!args || typeof args.code !== 'string' || Object.keys(args).length !== 1
        || !args.code.trim() || args.code.length > 8192 || args.code.includes('\0') || !args.code.isWellFormed()
        || !append.before?.trim() || args.code.includes(append.before.trim()) || !append.current()) return '';
    const gap = append.before.endsWith('\n') ? '\n' : '\n\n';
    return JSON.stringify({ a: 'replace', p: append.file, old: append.before, new: append.before + gap + args.code });
  }
  // A narrower interface for a single direct assertion. This is still a
  // worker-authored shell action, subject to the ordinary parser, sandbox,
  // assertion review and evidence rules. No assertion gets credit here.
  if (focusJs) {
    if (calls.length !== 1 || !allowed.includes('shell') || calls[0]?.function?.name !== 'check_javascript') return '';
    let args = calls[0].function.arguments;
    try { if (typeof args === 'string') args = JSON.parse(args); } catch { return ''; }
    if (!args || typeof args.code !== 'string' || Object.keys(args).length !== 1
        || !args.code.trim() || args.code.length > 16000 || args.code.includes('\0')) return '';
    const quoted = "'" + args.code.replaceAll("'", "'\\''") + "'";
    return JSON.stringify({ a: 'shell', c: 'node --input-type=module -e ' + quoted });
  }
  if (!calls.length) {
    const text = message?.content?.trim();
    if (text && allowed.includes('done')) return JSON.stringify({ a: 'done', summary: text });
    if (text && allowed.includes('respond')) return JSON.stringify({ a: 'respond', text });
    return '';
  }
  const actions = [];
  for (const call of calls) {
    const verb = call?.function?.name;
    if (!allowed.includes(verb)) return '';
    let args = call.function.arguments;
    try { if (typeof args === 'string') args = JSON.parse(args); } catch { return ''; }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
    if (verb === 'shell' && calls.length === 1 && allowed.includes('read_file') && Object.keys(args).length === 1) {
      const preview = previewAction(args.command);
      if (preview) return JSON.stringify(preview);
    }
    if (verb === 'read_files') {
      const paths = args.paths;
      if (calls.length !== 1 || !permitsList(allowed) || Object.keys(args).length !== 1
          || !Array.isArray(paths) || !paths.length || paths.length > fileListLimit
          || new Set(paths).size !== paths.length
          || !paths.every(p => typeof p === 'string' && p.trim() && p.length <= 1024
            && p.isWellFormed() && !/[\x00-\x1f\x7f]/.test(p))) return '';
      return JSON.stringify({a:'inspect', ops:paths.map(p=>({a:'read_file',p}))});
    }
    if (verb === recordCalls || verb === compareCalls) {
      if (!allowed.includes('shell') || calls.length !== 1) return '';
      const command = sampleCommand(verb, args, sample);
      return command ? JSON.stringify({ a: 'shell', c: command }) : '';
    }
    if (verb === 'check_python_examples') {
      if (!allowed.includes('shell') || calls.length !== 1 || Object.keys(args).length) return '';
      const command = pythonExampleCommand(examples);
      return command ? JSON.stringify({ a: 'shell', c: command }) : '';
    }
    try { actions.push({ a: verb, ...translateFields(actionDefinition(verb).fields, args, verb, false) }); } catch { return ''; }
  }
  const readOnly = actionDefinitionsInGroup('readOnly').map(d => d.verb);
  if (actions.length === 1) {
    const action = actions[0];
    if (action.a === 'inspect' && (!Array.isArray(action.ops) || action.ops.some(op => !allowed.includes(op.a) || !readOnly.includes(op.a)))) return '';
    return JSON.stringify(action);
  }
  if (allowed.includes('write_batch') && actions.every(action => action.a === 'write_file' && action.checkpoint === undefined && action.repair === undefined)) {
    const limit = actionDefinition('write_batch').fields.find(field => field.key === 'files').maxItems;
    if (actions.length <= limit) return JSON.stringify({ a: 'write_batch', files: actions.map(({ p, content }) => ({ p, content })) });
  }
  return allowed.includes('inspect') && actions.length <= INSPECT_MAX_OPS && actions.every(action => readOnly.includes(action.a))
    ? JSON.stringify({ a: 'inspect', ops: actions }) : '';
}

export function qwen4ToolIssue(data, allowed, focusJs = false, append = null) {
  if (append) return "No usable addition. Check the current file and edit with this turn's available functions.";
  if (focusJs) return "The standalone assertion needs a single check_javascript call with only a code string.";
  const calls = data.choices?.[0]?.message?.tool_calls;
  if (!Array.isArray(calls) || !calls.length)
    return "No usable tool call was returned. Select one available function.";
  const names = calls.map(call => {
    const name = call?.function?.name;
    return typeof name === "string" && /^[a-z][a-z0-9_]{0,47}$/.test(name) ? name : "(unnamed)";
  });
  const unavailable = names.find(name => !allowed.includes(name));
  if (unavailable) return unavailable + " is unavailable this turn. Select one of the offered functions.";
  if (names.length > 1)
    return "Rejected tool group " + names.slice(0, 4).join(" + ") + ". Send one function, wait for its result, then choose the next.";
  return "Rejected arguments for " + names[0] + ". Use this turn's advertised function schema.";
}
