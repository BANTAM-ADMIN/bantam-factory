// Translate the existing, turn-specific Bantam protocol at the llama.cpp boundary.
// Execution, validation, edit scope and verification remain owned by the agent.
import { actionDefinition, actionDefinitionsInGroup, INSPECT_MAX_OPS } from './action-protocol.js';
import { decomposeRenderedPrompt } from './chat-transport.js';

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

export function qwen4ToolMessages(prompt, allowed) {
  const rendered = decomposeRenderedPrompt(prompt);
  if (!rendered) throw new Error('Qwen4 native tools require a structured Bantam prompt');
  const messages = [];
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
    const id = 'call_bantam_' + i;
    const args = translateFields(definition.fields, action, action.a, true);
    // Slimmed history can carry a pointer to the authoritative open-file panel.
    if (action.note) args.note = action.note;
    messages.push({ role, content: '', tool_calls: [{ id, type: 'function', function: { name: action.a, arguments: JSON.stringify(args) } }] });
    messages.push({ role: 'tool', tool_call_id: id, content: next.content });
    i++;
  }
  if (allowed) {
    const instructions = ["Select one top-level function per turn, then wait for its observation."];
    const reads = actionDefinitionsInGroup('readOnly').map(d => d.verb).filter(verb => allowed.includes(verb));
    if (allowed.includes('inspect') && reads.length)
      instructions.push("For independent reads, call inspect once with ops drawn from: " + reads.join(", ") + ".");
    if (allowed.includes('query')) instructions.push("Call query on its own turn.");
    if (allowed.includes('write_batch')) instructions.push("Use one write_batch call to create several files.");
    const rule = instructions.join(" ");
    if (messages[0]?.role === 'system') messages[0].content += "\n\n" + rule;
    else messages.unshift({role:'system', content:rule});
  }
  return messages;
}

export function qwen4Tools(allowed) {
  const canInspect = actionDefinitionsInGroup('readOnly').some(definition => allowed.includes(definition.verb));
  return allowed.filter(verb => verb !== 'inspect' || canInspect).map(verb => {
    const definition = actionDefinition(verb);
    return { type: 'function', function: { name: verb, description: definition.prompt.help.trim(), parameters: parameters(definition.fields, verb, allowed) } };
  });
}

export function qwen4ToolAction(data, allowed) {
  const message = data.choices?.[0]?.message;
  if (data.choices?.[0]?.finish_reason === 'length') return '';
  const calls = message?.tool_calls ?? [];
  if (!Array.isArray(calls)) return '';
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

export function qwen4ToolIssue(data, allowed) {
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
