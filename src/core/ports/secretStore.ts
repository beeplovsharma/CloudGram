/**
 * Where login sessions and keys are kept.
 * Adapters: OS keychain (Tauri), passphrase-encrypted storage (web).
 */
export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}
