import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canResumeWriteFile, resumableWriteFilePrefix, writeFileContinuationGrammar } from '../src/output-limit-continuation.js';
import { QWEN_ASSISTANT_PREFILL } from '../src/profiles.js';
import { runAgent } from '../src/agent.js';

describe('output-limit continuation', () => {
  it('recognizes only an open write_file content string', () => {
    const prefix = '{"a":"write_file","p":"plan.md","content":"First line\\nSecond';
    assert.equal(resumableWriteFilePrefix(prefix), prefix);
    assert.equal(resumableWriteFilePrefix(prefix + "\\"), prefix + "\\");
    assert.equal(resumableWriteFilePrefix(prefix + '"'), null);
    assert.match(writeFileContinuationGrammar(prefix + '" '), /"}"$/);
    assert.match(writeFileContinuationGrammar(prefix + '\\'), /^root ::= escape schar/);
    for (let digits = 0; digits < 4; digits++) {
      assert.ok(writeFileContinuationGrammar(prefix + '\\u' + 'a'.repeat(digits))
        .startsWith('root ::= ' + 'hex '.repeat(4 - digits) + 'schar*'));
    }
    for (const invalid of ['\\z', '\\u7x', '\n', '","p":"other', '"}']) {
      assert.equal(writeFileContinuationGrammar(prefix + invalid), null);
    }
    assert.equal(resumableWriteFilePrefix('{"a":"shell","c":"echo hi'), null);
    assert.equal(canResumeWriteFile({}), true);
    assert.equal(canResumeWriteFile({ codex: true }), false);
    assert.equal(canResumeWriteFile({ chatTransportReady: true }), false);
  });

  it('continues a capped document action without regenerating its prefix', async (t) => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-continue-write-'));
    t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
    const prefix = '{"a":"write_file","p":"plan.md","content":"# Plan\\n\\nFirst section.\\n\\nSecond';
    const prompts = [];
    const grammars = [];
    const events = [];
    const model = {
      nPredict: 8192, assistantPrefill: QWEN_ASSISTANT_PREFILL, stop: [], actTemperature: null,
      async complete(prompt, opts) {
        prompts.push(String(prompt));
        grammars.push(opts.grammar);
        if (prompts.length === 1) return { content: 'Write the plan.', tokens: 4 };
        if (prompts.length === 3) assert.equal(fs.existsSync(path.join(workspace, "plan.md")), false);
        return prompts.length === 2
          ? { content: prefix, tokens: 8192, stoppedLimit: true }
          : { content: ' section.\\n\\nEnd.\\n"}', tokens: 12, stoppedEos: true };
      },
    };
    const result = await runAgent({ task: 'Write plan.md as a detailed plan.', workspace, model,
      maxTurns: 1, useGrammar: true, grounding: false, shellSandbox: 'host',
      verificationPolicy: 'after_edit', thinkMode: 'always', verificationScript: 'node -e "process.exit(3)"',
      onEvent: e => events.push(e) });
    assert.equal(prompts.length, 3);
    assert.ok(grammars[1]);
    assert.equal(grammars[2], writeFileContinuationGrammar(prefix));
    assert.ok(prompts[2].endsWith('Write the plan.\n</think>\n\n' + prefix));
    assert.equal(events.filter(e => e.type === 'auto_verify' && e.trigger === 'continued-write').length, 1);
    assert.match(result.turns[0].observation, /auto-verify.*FAIL/);
    assert.equal(result.turns[0].verificationEvidence.status, 'fail');
    assert.equal(fs.readFileSync(path.join(workspace, 'plan.md'), 'utf8'),
      '# Plan\n\nFirst section.\n\nSecond section.\n\nEnd.\n');
    assert.equal(result.rejectedOutputs[0].kind, 'output_limit');
  });

  it('retains the target and checks a file only once across two cutoffs', async t => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-split-escape-'));
    t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
    const file = path.join(workspace, 'answer.txt');
    fs.writeFileSync(file, 'original');
    const prefix = '{"a":"write_file","p":"answer.txt","content":"\\u';
    const pieces = [prefix, '26', '03"}'];
    const grammars = [];
    const result = await runAgent({
      workspace, task: 'Write a snowman in answer.txt.', maxTurns: 1, grounding: false,
      shellSandbox: 'host', verificationScript: 'node -e "process.exit(0)"',
      model: { assistantPrefill: '', async complete(prompt, opts) {
        assert.equal(fs.readFileSync(file, 'utf8'), 'original');
        grammars.push(opts.grammar);
        const content = pieces.shift();
        return { content, tokens: 8, stoppedLimit: pieces.length > 0 };
      } },
    });
    assert.equal(grammars[1], writeFileContinuationGrammar(prefix));
    assert.equal(grammars[2], writeFileContinuationGrammar(prefix + '26'));
    assert.equal(fs.readFileSync(file, 'utf8'), '☃');
    assert.equal(result.metrics.autoVerifies, 1);
  });

  it('restarts a repetitive source draft with a fresh grammar and retains the rejected evidence', async t => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-repetitive-write-'));
    t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
    const source = Array.from({length: 18}, (_, i) =>
      `def sample_${i}():\n    orders = [{'id': 'order-${i}', 'quantity': ${i}}]\n    path = Path('sample_${i}.json')\n    path.write_text(json.dumps(orders))\n    return str(path)`).join('\n\n');
    const prefix = JSON.stringify({a: 'write_file', p: 'check_data.py', content: source}).slice(0, -2);
    const prompts = [], events = [];
    const model = {nPredict: 8192, assistantPrefill: '', async complete(prompt, opts) {
      prompts.push(prompt);
      if (prompts.length === 1) return {content: prefix, tokens: 8192, stoppedLimit: true};
      assert.equal(prompts.length, 2, 'recover once instead of extending the same draft');
      assert.ok(opts.grammar, 'the next action starts from a fresh JSON root');
      assert.ok(!prompt.endsWith(prefix), 'repetitive source is not assistant prefill');
      assert.doesNotMatch(prompt, /Continue and FINISH this file next/);
      assert.match(prompt, /\[repetitive-source\]/);
      assert.equal(fs.existsSync(path.join(workspace, 'check_data.py')), false);
      return {content: JSON.stringify({a: 'write_file', p: 'check_data.py', content: 'assert sum([1, 2]) == 3\n'}), tokens: 20};
    }};
    const result = await runAgent({task: 'Write check_data.py with a compact executable assertion.', workspace, model,
      maxTurns: 1, useGrammar: true, grounding: false, shellSandbox: 'host',
      verificationPolicy: 'after_edit', onEvent: event => events.push(event)});
    assert.equal(fs.readFileSync(path.join(workspace, 'check_data.py'), 'utf8'), 'assert sum([1, 2]) == 3\n');
    assert.equal(result.pendingOutputCheckpoint, null);
    assert.equal(result.rejectedOutputs[0].rawOutput, prefix);
    assert.ok(result.outputCheckpoints.some(c => c.draftPath && fs.existsSync(path.join(workspace, c.draftPath))));
    assert.ok(events.some(e => e.type === 'degenerate_output' && e.kind === 'source-blocks'));
    assert.ok(events.some(e => e.type === 'invalid' && e.continuing === false && e.checkpointContinuing === false));
  });
});

it('retries an empty capped Qwen4 reply with thinking off for the current action', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-native-output-retry-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const modes = [];
  const events = [];
  const model = {
    profile: { nativeTools: true }, assistantPrefill: '', nPredict: 16384,
    async complete(_prompt, opts) {
      modes.push(opts.qwen4Native.thinkMode);
      if (modes.length === 1) return { content: '', tokens: 16384, stoppedLimit: true };
      return { content: '{"a":"done","summary":"Ready."}', tokens: 8 };
    },
  };

  const result = await runAgent({
    task: 'Say ready.', workspace, model, maxTurns: 1, useGrammar: true,
    grounding: false, shellSandbox: 'host', thinkMode: 'always',
    onEvent: event => events.push(event),
  });

  assert.deepEqual(modes, ['always', 'off']);
  assert.equal(result.done, true);
  assert.equal(events.filter(event => event.type === 'native_action_only_retry').length, 1);
});
