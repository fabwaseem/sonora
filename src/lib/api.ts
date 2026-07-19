import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type SetupResumeMode = "fresh" | "continue" | "repair";

export interface RuntimeStatus {
  runtime: string;
  ready: boolean;
  envReady: boolean;
  resumeMode?: SetupResumeMode;
  needsReset?: boolean;
  port: number;
  backendUrl: string;
}

export interface SetupEvent {
  type: string;
  phase?: string;
  percent?: number;
  message?: string;
}

export const api = {
  status: () => invoke<RuntimeStatus>("get_runtime_status"),
  checkOnline: () => invoke<boolean>("check_online"),
  runSetup: (reset = false) => invoke<void>("run_setup", { reset }),
  resetSetup: () => invoke<void>("reset_setup"),
  startBackend: () => invoke<number>("start_backend"),
  stopBackend: () => invoke<void>("stop_backend"),
  openModelsFolder: () => invoke<void>("open_models_folder"),
  openDownloadsFolder: () => invoke<void>("open_downloads_folder"),
  /** Write a file into the user Downloads folder. Returns the absolute path. */
  saveDownloadFile: (filename: string, contents: Uint8Array | number[]) =>
    invoke<string>("save_download_file", {
      filename,
      contents: Array.from(contents),
    }),
  downloadModel: (engine: string) => invoke<void>("download_model", { engine }),
  onSetupProgress: async (cb: (e: SetupEvent) => void): Promise<UnlistenFn> =>
    listen<SetupEvent>("setup://progress", (ev) => cb(ev.payload)),
};
