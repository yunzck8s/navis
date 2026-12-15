import type { NavisDesktopApi, NavisPreloadApi } from "@navis/ipc-contract";

declare global {
  interface Window {
    navis?: NavisPreloadApi;
  }
}

export type { NavisDesktopApi, NavisPreloadApi };
