import { loadUserSettings, saveUserSetting } from "./user-settings.js";

export const modelingWorkers = ["off", "sculta", "sculta-blender"];
export function modelingWorkerPreference(settings = loadUserSettings()) {
  return modelingWorkers.includes(settings.studioModelingWorker) ? settings.studioModelingWorker : "off";
}
export function saveModelingWorker(worker, file) {
  if (!modelingWorkers.includes(worker)) throw Error("Choose off, sculta or sculta-blender");
  if (!saveUserSetting("studioModelingWorker", worker, file)) throw Error("Could not save modeling worker");
  return worker;
}


export function nedoPreference(env = process.env, settings = loadUserSettings()) {
  const root = env.BANTAM_NEDO_ROOT ?? settings.studioNedo?.root;
  const python = env.BANTAM_NEDO_PYTHON ?? settings.studioNedo?.python;
  return root && python ? { root, python } : null;
}
