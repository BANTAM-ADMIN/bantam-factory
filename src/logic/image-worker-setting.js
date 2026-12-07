import { loadUserSettings, saveUserSettings } from "./user-settings.js";
import path from "node:path";
import { generationProvider, readComfyConfig } from "./comfyui-client.js";

export const imageWorkers = ["off", "local", "codex"];
export function imageWorkerPreference(settings = loadUserSettings()) {
  const chosen = settings.imageGenerationProvider;
  if (chosen === "comfyui") return "local";
  return imageWorkers.includes(chosen)
    ? chosen
    : settings.imageMode === true
      ? "codex"
      : "off";
}
export function effectiveImageWorker(env, settings = loadUserSettings()) {
  if (
    env.BANTAM_IMAGE_GENERATION_PROVIDER ||
    env.BANTAM_CODEX_IMAGE !== undefined
  ) {
    const p = generationProvider(env);
    return p === "comfyui" ? "local" : p;
  }
  return imageWorkerPreference(settings);
}
export function imageWorkerSettings() {
  const settings = loadUserSettings();
  return {
    worker: imageWorkerPreference(settings),
    ...(settings.comfyConfigPath && { comfyConfig: settings.comfyConfigPath }),
  };
}
export function saveImageWorker(worker, file, { comfyConfig, cuiRoot } = {}) {
  if (!imageWorkers.includes(worker)) throw Error("Choose local, codex or off");
  if (comfyConfig !== undefined && (typeof comfyConfig !== "string" || (comfyConfig && !path.isAbsolute(comfyConfig))))
    throw Error("Use the absolute path to the ComfyUI configuration on the Bantam host");
  if (comfyConfig) readComfyConfig(process.cwd(), { BANTAM_COMFYUI_CONFIG: comfyConfig });
  if (
    !saveUserSettings(
      {
        imageGenerationProvider: worker === "local" ? "comfyui" : worker,
        imageMode: worker === "codex",
        ...(comfyConfig !== undefined && { comfyConfigPath: comfyConfig || null }),
        ...(cuiRoot && { studioCuiRoot: cuiRoot }),
      },
      file,
    )
  )
    throw Error("Could not save image worker");
  return worker;
}
