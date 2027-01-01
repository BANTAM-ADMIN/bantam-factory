// A real TTY fixture for the browser transport. Never calls a model or edits code.
import readline from "node:readline";
import fs from "node:fs";
import path from "node:path";
if (process.argv[2] === "factory") {
  console.log(
    JSON.stringify({
      kind: "bantam.factory-list",
      jobs: [],
      cwd: process.cwd(),
      args: process.argv.slice(2),
    }),
  );
  process.exit(0);
}
console.log(`TTY:${Boolean(process.stdin.isTTY && process.stdout.isTTY)}`);
console.log(`CWD:${process.cwd()}`);
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});
let remembered = "", preview = false;
let awaitingResume = process.argv.includes("--plan");
const prompt = () => {
  rl.setPrompt(
    awaitingResume ? "Choose a run [0]: " : "\x1b[33mbantam\x1b[0m ❯ ",
  );
  rl.prompt();
};
rl.on("line", (line) => {
  if (awaitingResume) {
    awaitingResume = line !== "0";
    prompt();
    return;
  }
  if (line === "exit") {
    rl.close();
    return;
  }
  console.log(`INPUT:${line}`);
  if (line === "ask-approval") {
    process.stdout.write(
      "allow network for this? [y]es once / [a]lways this session / [N]o: ",
    );
    return;
  }
  if (line === ":commonplace on")
    console.log("Commonplace on for this session.");
  if (line === ":commonplace off")
    console.log(
      "Commonplace off. Subsequent requests use the ordinary Bantam tool set.",
    );
  if (line === ":rea on")
    console.log("REA on (fixture); requests can use rea_tools/rea_tool.");
  if (line === ":rea off") console.log("REA off.");
  if (line.startsWith("ask: remember "))
    remembered = line.slice("ask: remember ".length);
  if (line === "ask: preview") {
    preview = true;
    fs.writeSync(3, 'invalid\n[0,"Dr"]\n[9,"stale"]\n[2,"a');
    fs.writeSync(3, 'ft Ω"]\n');
    return;
  }
  if (preview && line === "continue") {
    preview = false;
    line = "ask: preview";
  }
  if (line.startsWith("ask:")) {
    const root = path.join(process.cwd(), ".bantam", "runs");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, "2026-fixture-chat-r0.json"),
      JSON.stringify({
        request: line,
        startedAt: new Date().toISOString(),
        partial: false,
        disposition: "responded",
        summary:
          line === "ask: recall"
            ? "Remembered: " + remembered
            : "A clean canonical response.",
      }),
    );
  }
  if (line.startsWith(":model "))
    console.log(`Now using ${line.slice(7)} @ fixture`);
  prompt();
});
rl.on("SIGINT", () => {
  console.log("INTERRUPTED");
  prompt();
});
rl.on("close", () => process.exit(0));
prompt();
