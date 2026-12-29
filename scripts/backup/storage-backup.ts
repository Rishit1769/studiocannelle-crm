import "dotenv/config";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { backupAndVerifyStorage, parseKey, decryptStorageArchive } from "./storage-archive";

async function main() {
  const keyFile = process.env.BACKUP_KEY_FILE?.trim() || path.join(process.env.HOME ?? process.cwd(), ".config/studiocannelle-crm/backup.key");
  const outputDir = process.env.BACKUP_OUTPUT_DIR?.trim() || path.join(process.env.HOME ?? process.cwd(), "studiocannelle-crm-deploy/backups");
  const sourceDir = process.env.LOCAL_ATTACHMENT_STORAGE_DIR?.trim();
  if (!sourceDir) throw new Error("LOCAL_ATTACHMENT_STORAGE_DIR is required.");
  const key = parseKey(await readFile(keyFile, "utf8"));
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const result = await backupAndVerifyStorage({ sourceDir, outputDir, key });
  console.log(JSON.stringify(result, null, 2));
}

async function drill() {
  const root = await mkdtemp(path.join(tmpdir(), "crm-storage-drill-"));
  const source = path.join(root, "attachments");
  const output = path.join(root, "backups");
  const wrongKey = Buffer.alloc(32, 7);
  try {
    await mkdir(path.join(source, "call-audio"), { recursive: true });
    await mkdir(output, { recursive: true, mode: 0o700 });
    await writeFile(path.join(source, "call-audio", "synthetic-call.mp3"), Buffer.from("ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000synthetic-mp3-payload"));
    await writeFile(path.join(source, "synthetic-attachment.txt"), "private attachment");
    const key = Buffer.from("11".repeat(32), "hex");
    const result = await backupAndVerifyStorage({ sourceDir: source, outputDir: output, key });
    if (result.manifest.callAudioCount !== 1 || result.manifest.fileCount !== 2) throw new Error("Expected one call recording and two files.");
    const blob = await readFile(path.join(output, result.backupFile));
    let tamperedRejected = false;
    try {
      const tampered = Buffer.from(blob);
      tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
      decryptStorageArchive(tampered, key);
    } catch {
      tamperedRejected = true;
    }
    let wrongKeyRejected = false;
    try {
      decryptStorageArchive(blob, wrongKey);
    } catch {
      wrongKeyRejected = true;
    }
    if (!tamperedRejected || !wrongKeyRejected) throw new Error("Tamper or wrong-key verification failed.");
    console.log(JSON.stringify({ drill: "PASS", ...result.manifest, tamperedRejected, wrongKeyRejected }, null, 2));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const command = process.argv[2] ?? "drill";
(command === "backup" ? main() : drill()).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Storage backup drill failed.");
  process.exitCode = 1;
});
