// Add-ons: everything BANTAM can use but does not ship. The harness repo
// stays pure — no weights and no inference server vendored.
// Add-ons install under ~/.bantam/addons/<name> on explicit request
// (doctor --setup, or `bantam addons install <name>`), with sizes shown
// before any download and checksummed/resumable transfers.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { findLlamaServer } from "./llama-install.js";
import { DEFAULT_REPO, DEFAULT_QUANT, QUANTS, EXTRAS, ggufName, modelsDir } from "./provision.js";
import { REA_SOURCE, REA_VERSION, findReaRoot, reaInstalledVersion, installRea, REA_INSTALL_HINT } from "./rea-addon.js";
import { commonplaceInstalled, installCommonplace, commonplaceInstallMessage, COMMONPLACE_INSTALL_HINT } from "./commonplace-addon.js";

export function addonsRoot() {
  return process.env.BANTAM_ADDONS_DIR || path.join(os.homedir(), ".bantam", "addons");
}

const GB = (n) => `${(n / 1e9).toFixed(1)} GB`;

export const ADDONS = [
  {
    name: "commonplace",
    label: "Commonplace knowledge and memory MCP/API",
    what: "Simple English Wikipedia + source-linked notes; ~3.52 GB pack plus CPU dependencies; opt in with --commonplace",
    status() { try{return commonplaceInstalled();}catch(error){return {installed:false,detail:error.message};} },
    installHint: COMMONPLACE_INSTALL_HINT,
    async install() { return commonplaceInstallMessage(await installCommonplace()); },
  },
  {
    name: "llama-cpp",
    label: "llama.cpp server (prebuilt)",
    what: "local inference server — Vulkan/Metal prebuilt, ~50 MB",
    status() {
      const bin = findLlamaServer(path.join(addonsRoot(), "llama-cpp"));
      return bin ? { installed: true, detail: bin } : { installed: false, detail: "not installed" };
    },
    installHint: "bantam doctor --install-llama",
  },
  {
    name: "local-model",
    label: `local model (${DEFAULT_REPO})`,
    what: `stock Apache-2.0 weights, ${GB(QUANTS[DEFAULT_QUANT])} (${DEFAULT_QUANT})`,
    status() {
      const f = path.join(modelsDir(), ggufName());
      try { const st = fs.statSync(f); return { installed: st.size > 1e9, detail: f }; }
      catch { return { installed: false, detail: `not found in ${modelsDir()}` }; }
    },
    installHint: "bantam doctor --provision",
  },
  {
    name: "vision",
    label: "vision companion (mmproj)",
    what: `screenshot/image input for the local model, ${GB(EXTRAS.vision.bytes)}`,
    status() {
      const f = path.join(modelsDir(), EXTRAS.vision.file);
      return fs.existsSync(f) ? { installed: true, detail: f } : { installed: false, detail: "not installed" };
    },
    installHint: "bantam doctor --provision-extra vision",
  },
  {
    name: "mtp",
    label: "speculative-decoding sidecar (MTP)",
    what: `faster generation for the local model, ${GB(EXTRAS.mtp.bytes)}`,
    status() {
      const f = path.join(modelsDir(), EXTRAS.mtp.file);
      return fs.existsSync(f) ? { installed: true, detail: f } : { installed: false, detail: "not installed" };
    },
    installHint: "bantam doctor --provision-extra mtp",
  },
  {
    name: "rea",
    label: `REA reverse-engineering MCP (${REA_VERSION}${REA_SOURCE.tarball ? ", BANTAM-ADMIN/rea fork" : ""}, MIT)`,
    what: "binaries, ROMs, archives, Electron/JS apps — about 230 MB installed; enable per run with --rea or :rea on",
    status() {
      const root = findReaRoot();
      return root ? { installed: true, detail: `${reaInstalledVersion(root) ?? "?"} at ${root}` } : { installed: false, detail: "not installed" };
    },
    installHint: REA_INSTALL_HINT,
    async install() {
      const { root, version } = await installRea();
      return `REA ${version} installed at ${root}. Enable it with --rea, or :rea on inside a session.`;
    },
  },
];

export function renderAddons() {
  const lines = ["Add-ons live in " + addonsRoot() + " and " + modelsDir() + " — never in the repo.", ""];
  for (const a of ADDONS) {
    const st = a.status();
    lines.push(`  ${st.installed ? "●" : "○"} ${a.name.padEnd(12)} ${a.label}`);
    lines.push(`      ${a.what}`);
    lines.push(`      ${st.installed ? st.detail : "install: " + a.installHint}`);
  }
  return lines.join("\n");
}
