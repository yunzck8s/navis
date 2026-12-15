import fs from "node:fs";
import path from "node:path";
import {
  type AppSettings,
  type AppSettingsPatch,
  AppSettingsPatchSchema,
  AppSettingsSchema,
  DEFAULT_APP_SETTINGS,
} from "@navis/ipc-contract";

export type SettingsChangeListener = (
  next: AppSettings,
  prev: AppSettings,
) => void;

/**
 * Main-process authoritative persistence for all Navis user settings
 * (`<dataDir>/settings.json`). Replaces scattered renderer localStorage keys so
 * OS integrations, VM config, CLI paths, and storage relocation share one source
 * of truth.
 */
export class SettingsStore {
  private filePath: string;
  private current: AppSettings;
  private readonly listeners = new Set<SettingsChangeListener>();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "settings.json");
    this.current = this.loadFromDisk();
  }

  getFilePath(): string {
    return this.filePath;
  }

  get(): AppSettings {
    return {
      ...this.current,
      trustedFolders: [...this.current.trustedFolders],
      hideGlobs: [...this.current.hideGlobs],
      shortcuts: { ...this.current.shortcuts },
    };
  }

  update(patch: AppSettingsPatch): AppSettings {
    const parsedPatch = AppSettingsPatchSchema.parse(patch);
    const prev = this.current;
    const merged = AppSettingsSchema.parse({
      ...prev,
      ...parsedPatch,
      shortcuts:
        parsedPatch.shortcuts !== undefined
          ? { ...parsedPatch.shortcuts }
          : { ...prev.shortcuts },
    });
    this.current = merged;
    this.saveToDisk(merged);
    for (const listener of this.listeners) {
      try {
        listener(this.get(), prev);
      } catch {
        // ignore listener errors
      }
    }
    return this.get();
  }

  resetShortcuts(): AppSettings {
    return this.update({ shortcuts: {} });
  }

  onChange(listener: SettingsChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Rebinds the backing file after a storage directory relocation.
   * Writes current in-memory settings if the target file does not exist yet,
   * otherwise loads from the relocated file.
   */
  rebindDataDir(newDataDir: string): void {
    this.filePath = path.join(newDataDir, "settings.json");
    if (fs.existsSync(this.filePath)) {
      this.current = this.loadFromDisk();
    } else {
      this.saveToDisk(this.current);
    }
  }

  private loadFromDisk(): AppSettings {
    try {
      if (!fs.existsSync(this.filePath)) {
        return AppSettingsSchema.parse(DEFAULT_APP_SETTINGS);
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as unknown;
      return AppSettingsSchema.parse(raw ?? {});
    } catch {
      return AppSettingsSchema.parse(DEFAULT_APP_SETTINGS);
    }
  }

  private saveToDisk(settings: AppSettings): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(settings, null, 2), "utf8");
    fs.renameSync(tmpPath, this.filePath);
  }
}
