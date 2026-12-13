import type { NavisPreloadApi } from "@navis/ipc-contract";

declare global {
  interface Window {
    navis?: NavisPreloadApi;
  }
}

export {};
