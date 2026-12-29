import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { backupAndVerifyStorage, decryptStorageArchive, encryptStorageArchive, parseKey } from "../../scripts/backup/storage-archive";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("private storage backup including call recordings", () => {
  it("archives call-audio MP3 files, verifies restore and rejects tampering", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "crm-storage-test-"));
    dirs.push(root);
    const source = path.join(root, "attachments");
    const output = path.join(root, "backups");
    await mkdir(path.join(source, "call-audio"), { recursive: true });
    await mkdir(output, { recursive: true });
    const mp3 = Buffer.from("ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000synthetic-call-audio");
    await writeFile(path.join(source, "call-audio", "recording.mp3"), mp3);
    await writeFile(path.join(source, "other.bin"), Buffer.from("attachment data"));
    const key = parseKey("11".repeat(32));
    const result = await backupAndVerifyStorage({ sourceDir: source, outputDir: output, key });
    expect(result.manifest.restoreVerification).toMatchObject({ pass: true, files: 2, callAudioFiles: 1 });
    expect(result.manifest.callAudioCount).toBe(1);
    const saved = await readFile(path.join(output, result.backupFile));
    const archive = decryptStorageArchive(saved, key);
    expect(archive.byteLength).toBe(result.manifest.plaintextBytes);
    const tampered = Buffer.from(saved);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    expect(() => decryptStorageArchive(tampered, key)).toThrow();
    expect(() => decryptStorageArchive(saved, Buffer.alloc(32, 9))).toThrow();
    expect(encryptStorageArchive(archive, key).byteLength).toBeGreaterThan(archive.byteLength);
  });
});
