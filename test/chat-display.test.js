import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { loadAnimations } from "../src/rooster.js";
import { visibleWidth, elideMiddle, wrapPlain } from "../src/logic/first-screen.js";
import { sessionBanner, answerLine, answerHeading, commandAlias, completeCommand } from "../src/logic/chat-display.js";

const color = (style, text) => "\x1b[" + style + "m" + text + "\x1b[0m";
const bird = loadAnimations("micro").idle.frames[0].trimEnd().split("\n");

test("framed session fits the tty and never adds lines through metadata", () => {
  const profile = {
    model: "big/model-abc \x1b[2J🚀 e\u0301 " + "w".repeat(58),
    host: "localhost:1234", version: "1.0", verify: "node --test\nforged",
    context: "extension", sandbox: "Docker", paint: color,
    dir: "/home/用户/📂/project" + "x".repeat(60),
    rows: 30, bird,
  };
  for (const cols of [20, 23, 25, 35, 42, 66, 68, 69, 80, 90, 110, 180]) {
    const raw = sessionBanner({ ...profile, cols });
    assert.doesNotMatch(raw, /\x1b\[2J|\nforged|\ufffd/);
    const lines = raw.split("\n");
    assert.ok(lines.length <= 12);
    for (const row of lines) {
      const width = visibleWidth(row);
      assert.ok(width < cols, cols + ": " + plain(row));
      if (/^ [│╭╰]/.test(plain(row))) assert.equal(width, Math.min(107, cols - 1));
    }
    if (cols >= 42) assert.match(plain(raw), /:help/);
  }
});

test("shell policy and verification remain explicit with or without colour", () => {
  const render = extra => plain(sessionBanner({ model: "m", dir: ".", context: "rebuild", ...extra }));
  assert.match(render({}), /Offline/);
  assert.match(render({ network: true, paint: color }), /Network on/);
  assert.match(render({ installs: true }), /Installs allowed/);
  assert.match(render({ isolated: false }), /No isolation/);
  assert.match(render({}), /None configured/);
  assert.match(render({ verify: "node --test", auto: true }), /node --test\s+·\s+auto/);
});

test("wide and joined glyphs keep their cell widths and survive elision and wrapping", () => {
  assert.equal(visibleWidth(color("1", "漢e\u0301👩‍💻")), 5);
  assert.equal(visibleWidth("🇫🇷"), 2);
  assert.equal(elideMiddle("中文工作目录", 5), "中…录");
  assert.equal(elideMiddle("prefix---👩‍💻", 5), "pr…👩‍💻");
  assert.equal(elideMiddle("abcd", 1), "…");
  assert.deepEqual(wrapPlain("甲乙丙丁\n\ne\u0301e\u0301👩‍💻", 3),
    ["甲", "乙", "丙", "丁", "", "e\u0301e\u0301", "👩‍💻"]);
  assert.deepEqual(wrapPlain("    pass\n\nmany words here", 9), ["    pass", "", "many", "words", "here"]);
  assert.deepEqual(wrapPlain("abcdefghij", 5), ["abcde", "fghij"]);
});

test("only complete chat command names get slash aliases", () => {
  assert.equal(commandAlias("/model local-2"), ":model local-2");
  assert.equal(commandAlias("/help"), ":help");
  for (const text of ["/model/file", "/tmp", "help me", "/context.js", ":help", "read /model"])
    assert.equal(commandAlias(text), text);
  assert.deepEqual(completeCommand("/hel"), [["/help"], "/hel"]);
  assert.deepEqual(completeCommand(":usa"), [[":usage"], ":usa"]);
  assert.deepEqual(completeCommand("use /he"), [[], "use /he"]);
});

test("answer text handles light formatting and strips terminal controls", () => {
  assert.equal(plain(answerLine("### Ready", color)), "Ready");
  assert.equal(plain(answerLine("**Hi** `hello` \x1b[2J", color)), "Hi hello ");
  assert.equal(plain(answerLine("a\x07b\u202ec", color)), "a b c");
  assert.ok(visibleWidth(answerHeading(42, color)) < 42);
});
