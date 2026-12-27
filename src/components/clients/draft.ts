export const CLIENT_DRAFT_PREFIX = "sc:clients:";

function storageAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.sessionStorage !== "undefined";
}

export function readSessionValue<T>(key: string): T | null {
  if (!storageAvailable()) return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeSessionValue(key: string, value: unknown): void {
  if (!storageAvailable()) return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or privacy mode: draft persistence is best-effort only.
  }
}

export function removeSessionValue(key: string): void {
  if (!storageAvailable()) return;
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore storage failures.
  }
}

export function clearClientDrafts(): void {
  if (!storageAvailable()) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      if (key && key.startsWith(CLIENT_DRAFT_PREFIX)) keys.push(key);
    }
    for (const key of keys) window.sessionStorage.removeItem(key);
  } catch {
    // Ignore storage failures.
  }
}

export function clientDraftKey(...parts: string[]): string {
  return `${CLIENT_DRAFT_PREFIX}${parts.join(":")}`;
}
