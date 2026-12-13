/**
 * Small records kept across restarts, so an upload stopped by a reload or a
 * closed app carries on where it was rather than from the start.
 * Adapters: localStorage. Values must survive JSON.
 */
export interface ResumeStore {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  /** Forget everything, as when signing out. */
  clear(): void;
}

/** Keeps nothing: transfers start over after a restart. */
export const forgetfulResumeStore: ResumeStore = {
  get: () => undefined,
  set: () => {},
  delete: () => {},
  clear: () => {},
};
