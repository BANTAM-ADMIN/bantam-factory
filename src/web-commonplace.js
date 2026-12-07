// Resolve the host's existing Commonplace connection for web-owned CLI children.
import fs from "node:fs";
import path from "node:path";
import {
  commonplaceConfigFile,
  commonplaceInstalled,
} from "./commonplace-addon.js";
export function resolveWebCommonplace(env = process.env) {
  let saved = {};
  const config = path.resolve(commonplaceConfigFile(env));
  try {
    saved = JSON.parse(fs.readFileSync(config, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT")
      throw Error("Cannot read Commonplace connection settings.");
  }
  const url = new URL(
    env.COMMONPLACE_URL || saved.url || "http://127.0.0.1:18486",
  );
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw Error("Commonplace requires a local HTTP origin.");
  const tokenFile = env.COMMONPLACE_TOKEN_FILE || saved.tokenFile;
  const token =
    env.COMMONPLACE_TOKEN ||
    (tokenFile
      ? fs.readFileSync(path.resolve(tokenFile), "utf8").trim()
      : null);
  if (typeof token !== "string" || token.length < 24)
    throw Error(
      "Commonplace connection credentials are missing. Configure its existing token file before enabling it.",
    );
  return {
    url: url.origin,
    token,
    tokenFile: tokenFile ? path.resolve(tokenFile) : null,
    config,
    installed: commonplaceInstalled(env),
    environment: {
      ...env,
      COMMONPLACE_CONFIG: config,
      COMMONPLACE_URL: url.origin,
      ...(tokenFile ? { COMMONPLACE_TOKEN_FILE: path.resolve(tokenFile) } : {}),
    },
  };
}
