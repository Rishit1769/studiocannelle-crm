import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const BACKUP_MAGIC = Buffer.from("SCBK1", "ascii");
const BACKUP_AAD = Buffer.from("studiocanelle-backup-drill-v1", "ascii");
const IV_BYTES = 12;

export type StorageFile = { path: string; size: number; sha256: string };

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function parseKey(raw: string): Buffer {
  const trimmed = raw.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed) ? Buffer.from(trimmed, "hex") : Buffer.from(trimmed, "utf8");
  if (key.length !== 32) throw new Error("Backup key must be 32 bytes (or 64 hex characters).");
  return key;
}

export function encryptStorageArchive(plain: Uint8Array, key: Buffer): Uint8Array {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(BACKUP_AAD);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([BACKUP_MAGIC, iv, cipher.getAuthTag(), encrypted]);
}

export function decryptStorageArchive(blob: Uint8Array, key: Buffer): Uint8Array {
  const data = Buffer.from(blob);
  if (data.length < BACKUP_MAGIC.length + IV_BYTES + 16 || !data.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) {
    throw new Error("Encrypted storage backup is invalid or truncated.");
  }
  const iv = data.subarray(BACKUP_MAGIC.length, BACKUP_MAGIC.length + IV_BYTES);
  const tag = data.subarray(BACKUP_MAGIC.length + IV_BYTES, BACKUP_MAGIC.length + IV_BYTES + 16);
  const ciphertext = data.subarray(BACKUP_MAGIC.length + IV_BYTES + 16);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(BACKUP_AAD);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function runTar(args: string[], input?: Uint8Array, maxBuffer = 2 * 1024 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", args, { stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout!.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr!.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", (error) => reject(new Error(`tar failed to start: ${error.message}`)));
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`tar exited ${String(code)}: ${Buffer.concat(errors).toString("utf8").slice(-500)}`));
      else resolve(Buffer.concat(chunks));
    });
    if (input && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(Buffer.from(input));
    }
    if (chunks.reduce((total, chunk) => total + chunk.length, 0) > maxBuffer) {
      child.kill("SIGKILL");
      reject(new Error("Storage archive exceeded the in-memory safety limit."));
    }
  });
}

export async function listStorageFiles(rootDir: string): Promise<StorageFile[]> {
  const files: StorageFile[] = [];
  async function walk(directory: string, prefix: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(absolute, relative);
      else if (entry.isFile()) {
        const bytes = await readFile(absolute);
        files.push({ path: relative, size: bytes.byteLength, sha256: sha256Hex(bytes) });
      }
    }
  }
  await walk(rootDir, "");
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export async function archiveStorageDirectory(rootDir: string): Promise<Uint8Array> {
  const info = await stat(rootDir);
  if (!info.isDirectory()) throw new Error("Storage backup source must be a directory.");
  const resolved = path.resolve(rootDir);
  if (resolved === path.parse(resolved).root) throw new Error("Refusing to archive the filesystem root.");
  return runTar(["-czf", "-", "-C", resolved, "."]);
}

export async function restoreStorageArchive(archive: Uint8Array, targetDir: string): Promise<StorageFile[]> {
  const resolved = path.resolve(targetDir);
  const existing = await readdir(resolved).catch(() => null);
  if (existing && existing.length > 0) throw new Error("Refusing to restore into a non-empty directory.");
  await mkdir(resolved, { recursive: true });
  await runTar(["-xzf", "-", "-C", resolved], archive);
  return listStorageFiles(resolved);
}

export type StorageBackupResult = {
  backupFile: string;
  manifestFile: string;
  manifest: {
    formatVersion: 1;
    timestamp: string;
    algorithm: "aes-256-gcm";
    scope: "private-attachment-storage";
    fileCount: number;
    callAudioCount: number;
    plaintextBytes: number;
    plaintextSha256: string;
    ciphertextBytes: number;
    ciphertextSha256: string;
    keyFingerprint: string;
    restoreVerification: { pass: true; files: number; callAudioFiles: number; mode: "0600" };
  };
};

export async function backupAndVerifyStorage(options: {
  sourceDir: string;
  outputDir: string;
  key: Buffer;
  now?: Date;
}): Promise<StorageBackupResult> {
  const files = await listStorageFiles(options.sourceDir);
  const callAudioFiles = files.filter((file) => file.path.startsWith("call-audio/") && file.path.endsWith(".mp3"));
  const archive = await archiveStorageDirectory(options.sourceDir);
  const encrypted = encryptStorageArchive(archive, options.key);
  const timestamp = (options.now ?? new Date()).toISOString();
  const stamp = timestamp.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const backupFile = `storage-${stamp}.tar.gz.gcm`;
  const manifestFile = `storage-${stamp}.manifest.json`;
  const backupPath = path.join(options.outputDir, backupFile);
  const manifestPath = path.join(options.outputDir, manifestFile);
  await writeFile(backupPath, encrypted, { mode: 0o600 });
  await chmod(backupPath, 0o600);
  // Verify by decrypting the artifact from disk and restoring into an isolated empty directory.
  const onDisk = await readFile(backupPath);
  const restoredArchive = decryptStorageArchive(onDisk, options.key);
  const verifyDir = await mkdtemp(path.join(tmpdir(), "crm-storage-restore-"));
  try {
    const restored = await restoreStorageArchive(restoredArchive, verifyDir);
    const restoredAudio = restored.filter((file) => file.path.startsWith("call-audio/") && file.path.endsWith(".mp3"));
    if (restored.length !== files.length || restoredAudio.length !== callAudioFiles.length) {
      throw new Error("Restored storage file count does not match the source archive.");
    }
    for (const file of files) {
      const match = restored.find((candidate) => candidate.path === file.path);
      if (!match || match.sha256 !== file.sha256) throw new Error(`Restored storage file mismatch: ${file.path}`);
    }
  } finally {
    await rm(verifyDir, { recursive: true, force: true });
  }
  const manifest: StorageBackupResult["manifest"] = {
    formatVersion: 1,
    timestamp,
    algorithm: "aes-256-gcm",
    scope: "private-attachment-storage",
    fileCount: files.length,
    callAudioCount: callAudioFiles.length,
    plaintextBytes: archive.byteLength,
    plaintextSha256: sha256Hex(archive),
    ciphertextBytes: encrypted.byteLength,
    ciphertextSha256: sha256Hex(encrypted),
    keyFingerprint: createHash("sha256").update(options.key).digest("hex").slice(0, 12),
    restoreVerification: { pass: true, files: files.length, callAudioFiles: callAudioFiles.length, mode: "0600" },
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  await chmod(manifestPath, 0o600);
  return { backupFile, manifestFile, manifest };
}
