#!/usr/bin/env node
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const MAGIC = Buffer.from("SCBK1", "ascii");
const AAD = Buffer.from("studiocanelle-backup-drill-v1", "ascii");
const IV_BYTES = 12;
const ROOT = "/home/rishit/studiocannelle-crm-deploy";
const HOME = process.env.HOME || "/home/rishit";
const BACKUP_DIR = process.env.BACKUP_OUTPUT_DIR || path.join(ROOT, "backups");
const KEY_FILE = process.env.BACKUP_KEY_FILE || path.join(HOME, ".config/studiocannelle-crm/backup.key");
const CRED_FILE = process.env.BACKUP_DB_CRED_FILE || path.join(ROOT, "dbcred.txt");
const DB_NAME = process.env.BACKUP_DB_NAME || "studiocannelle_crm";
const REPO = process.env.BACKUP_GITHUB_REPO || "Rishit1769/studiocannelle-crm-backups";
const KEEP_DAYS = 30;

function envFileValue(file, key) {
  try {
    const text = readFileTextSync(file);
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith(`${key}=`)) return line.slice(key.length + 1).trim().replace(/^"|"$/g, "").replace(/^'|'$/g, "");
    }
  } catch { /* optional */ }
  return "";
}
import { readFileSync } from "node:fs";
function readFileTextSync(file) { return readFileSync(file, "utf8"); }

const storageDir = envFileValue("/home/rishit/studiocannelle-crm/.env", "LOCAL_ATTACHMENT_STORAGE_DIR") || path.join(ROOT, "attachments");
const th = (value) => createHash("sha256").update(value).digest("hex");

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: [options.input ? "pipe" : "ignore", "pipe", "pipe"], env: options.env || process.env });
    const out = []; const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`${command} exited ${code}: ${Buffer.concat(err).toString("utf8").slice(-500)}`));
      else resolve(Buffer.concat(out));
    });
    if (options.input) { child.stdin.on("error", () => undefined); child.stdin.end(options.input); }
  });
}

async function dbCreds() {
  const raw = await readFile(CRED_FILE, "utf8");
  const values = Object.fromEntries(raw.split(/\r?\n/).filter((line) => line.includes("=")).map((line) => { const i = line.indexOf("="); return [line.slice(0, i), line.slice(i + 1)]; }));
  if (!values.ROOTPASS) throw new Error("ROOTPASS missing from DB credential file.");
  return values.ROOTPASS;
}
const mysqlEnv = async () => ({ ...process.env, MYSQL_PWD: await dbCreds() });

function encryptBuffer(plain, key) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(AAD);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), encrypted]);
}
function decryptBuffer(blob, key) {
  const data = Buffer.from(blob);
  if (data.length < 5 + IV_BYTES + 16 || !data.subarray(0, 5).equals(MAGIC)) throw new Error("Invalid encrypted backup.");
  const iv = data.subarray(5, 5 + IV_BYTES);
  const tag = data.subarray(5 + IV_BYTES, 5 + IV_BYTES + 16);
  const ciphertext = data.subarray(5 + IV_BYTES + 16);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(AAD); decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
async function key() {
  const raw = (await readFile(KEY_FILE, "utf8")).trim();
  return /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "utf8");
}

async function query(sql) {
  const out = await run("mysql", ["--protocol=TCP", "-h", "127.0.0.1", "-P", "3306", "-u", "root", "-N", "-B", "--raw", "-e", sql], { env: await mysqlEnv() });
  return out.toString("utf8").trim();
}

async function backupDatabase(stamp, backupKey) {
  const dump = await run("mysqldump", ["--protocol=TCP", "-h", "127.0.0.1", "-P", "3306", "-u", "root", "--single-transaction", "--skip-lock-tables", "--quick", "--routines", "--triggers", "--events", "--hex-blob", "--skip-comments", "--no-tablespaces", "--set-gtid-purged=OFF", DB_NAME], { env: await mysqlEnv() });
  if (!dump.length) throw new Error("mysqldump returned no data.");
  const encrypted = encryptBuffer(dump, backupKey);
  const backupFile = `crm-${stamp}.sql.gcm`;
  const manifestFile = `crm-${stamp}.manifest.json`;
  const backupPath = path.join(BACKUP_DIR, backupFile);
  await writeFile(backupPath, encrypted, { mode: 0o600 }); await chmod(backupPath, 0o600);
  // Isolated restore verification into a fresh temporary database.
  const verifyDb = `studiocannelle_verify_${stamp.toLowerCase().replace(/[^a-z0-9]/g, "")}_test`;
  const env = await mysqlEnv();
  const beforeTables = (await query(`SELECT table_name FROM information_schema.tables WHERE table_schema='${DB_NAME}' ORDER BY table_name`)).split("\n");
  const beforeMigrations = await query(`SELECT migration_name, finished_at IS NOT NULL, rolled_back_at IS NOT NULL FROM ${DB_NAME}._prisma_migrations ORDER BY started_at`);
  const beforeFks = await query(`SELECT COUNT(*) FROM information_schema.referential_constraints WHERE constraint_schema='${DB_NAME}'`);
  const counts = [];
  for (const table of beforeTables) counts.push(`${table}=${await query(`SELECT COUNT(*) FROM \`${DB_NAME}\`.\`${table}\``)}`);
  await run("mysql", ["--protocol=TCP", "-h", "127.0.0.1", "-P", "3306", "-u", "root", "-e", `DROP DATABASE IF EXISTS \`${verifyDb}\`; CREATE DATABASE \`${verifyDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`], { env });
  try {
    const restored = decryptBuffer(Buffer.from(await readFile(backupPath)), backupKey);
    await run("mysql", ["--protocol=TCP", "-h", "127.0.0.1", "-P", "3306", "-u", "root", verifyDb], { env, input: restored });
    const afterTables = (await query(`SELECT table_name FROM information_schema.tables WHERE table_schema='${verifyDb}' ORDER BY table_name`)).split("\n");
    if (afterTables.join(",") !== beforeTables.join(",")) throw new Error("Restored database table list mismatch.");
    const afterMigrations = await query(`SELECT migration_name, finished_at IS NOT NULL, rolled_back_at IS NOT NULL FROM ${verifyDb}._prisma_migrations ORDER BY started_at`);
    if (afterMigrations !== beforeMigrations) throw new Error("Restored database migrations mismatch.");
    for (const entry of counts) {
      const [table, expected] = entry.split("=");
      const actual = await query(`SELECT COUNT(*) FROM \`${verifyDb}\`.\`${table}\``);
      if (actual !== expected) throw new Error(`Restored database count mismatch for ${table}.`);
    }
    const afterFks = await query(`SELECT COUNT(*) FROM information_schema.referential_constraints WHERE constraint_schema='${verifyDb}'`);
    if (afterFks !== beforeFks) throw new Error("Restored database foreign key count mismatch.");
  } finally {
    await run("mysql", ["--protocol=TCP", "-h", "127.0.0.1", "-P", "3306", "-u", "root", "-e", `DROP DATABASE IF EXISTS \`${verifyDb}\`;`], { env }).catch(() => undefined);
  }
  const manifest = {
    formatVersion: 1, timestamp: new Date().toISOString(), algorithm: "aes-256-gcm", serverVersion: await query("SELECT VERSION()"),
    database: DB_NAME, tableCount: beforeTables.length, fkCount: Number(beforeFks), migrationCount: beforeMigrations.split("\n").filter(Boolean).length,
    plaintextSha256: th(dump), plaintextBytes: dump.length, ciphertextSha256: th(encrypted), ciphertextBytes: encrypted.length,
    backupFile, keyFingerprint: createHash("sha256").update(backupKey).digest("hex").slice(0, 12),
    restoreVerification: { pass: true, tables: beforeTables.length, totalRows: counts.reduce((sum, entry) => sum + Number(entry.split("=")[1]), 0), foreignKeys: Number(beforeFks), migrations: beforeMigrations.split("\n").filter(Boolean).length },
  };
  await writeFile(path.join(BACKUP_DIR, manifestFile), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return { backupFile, manifestFile, encrypted, manifest };
}

async function listFiles(root) {
  const result = [];
  async function walk(dir, prefix) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name); const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(abs, rel);
      else if (entry.isFile()) { const bytes = await readFile(abs); result.push({ path: rel, size: bytes.length, sha256: th(bytes) }); }
    }
  }
  await walk(root, "");
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

async function backupStorage(stamp, backupKey) {
  const before = await listFiles(storageDir);
  const callAudioCount = before.filter((file) => file.path.startsWith("call-audio/") && file.path.endsWith(".mp3")).length;
  const archive = await run("tar", ["-czf", "-", "-C", storageDir, "."]);
  const encrypted = encryptBuffer(archive, backupKey);
  const backupFile = `storage-${stamp}.tar.gz.gcm`;
  const manifestFile = `storage-${stamp}.manifest.json`;
  const backupPath = path.join(BACKUP_DIR, backupFile);
  await writeFile(backupPath, encrypted, { mode: 0o600 }); await chmod(backupPath, 0o600);
  const verifyDir = await mkdtemp(path.join(tmpdir(), "crm-daily-restore-"));
  try {
    const restoredArchive = decryptBuffer(Buffer.from(await readFile(backupPath)), backupKey);
    await run("tar", ["-xzf", "-", "-C", verifyDir], { input: restoredArchive });
    const after = await listFiles(verifyDir);
    if (after.length !== before.length) throw new Error("Restored storage file count mismatch.");
    for (const file of before) {
      const match = after.find((item) => item.path === file.path);
      if (!match || match.sha256 !== file.sha256) throw new Error(`Restored storage mismatch: ${file.path}`);
    }
  } finally { await rm(verifyDir, { recursive: true, force: true }); }
  const manifest = {
    formatVersion: 1, timestamp: new Date().toISOString(), algorithm: "aes-256-gcm", scope: "private-attachment-storage",
    fileCount: before.length, callAudioCount, plaintextBytes: archive.length, plaintextSha256: th(archive), ciphertextBytes: encrypted.length,
    ciphertextSha256: th(encrypted), backupFile, keyFingerprint: createHash("sha256").update(backupKey).digest("hex").slice(0, 12),
    restoreVerification: { pass: true, files: before.length, callAudioFiles: callAudioCount, mode: "0600" },
  };
  await writeFile(path.join(BACKUP_DIR, manifestFile), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return { backupFile, manifestFile, encrypted, manifest };
}

async function githubToken() {
  try {
    const raw = (await readFile(path.join(HOME, ".git-credentials"), "utf8")).trim();
    const match = raw.match(/^https:\/\/([^:]+):([^@]+)@github\.com/);
    return match ? { user: decodeURIComponent(match[1]), token: decodeURIComponent(match[2]) } : null;
  } catch { return null; }
}
async function gh(token, method, repoPath, data) {
  const response = await fetch(`https://api.github.com${repoPath}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "studiocannelle-backup" },
    body: data ? JSON.stringify(data) : undefined,
  });
  const text = await response.text();
  let body = null; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body };
}
async function ensureRepo(token) {
  let res = await gh(token, "GET", `/repos/${REPO}`);
  if (res.status === 404) {
    const created = await gh(token, "POST", "/user/repos", { name: REPO.split("/")[1], private: true, description: "Encrypted daily backups (database + private storage).", auto_init: true });
    if (![200, 201].includes(created.status)) throw new Error(`Could not create backup repository (${created.status}).`);
    res = await gh(token, "GET", `/repos/${REPO}`);
  }
  if (res.status !== 200) throw new Error(`Could not read backup repository (${res.status}).`);
  return res.body.default_branch || "main";
}
async function uploadOffsite(token, branch, stamp, files) {
  const uploaded = [];
  for (const file of files) {
    const remotePath = `backups/${stamp}/${file.name}`;
    const put = await gh(token, "PUT", `/repos/${REPO}/contents/${remotePath}`, { message: `Daily backup ${stamp}: ${file.name}`, content: Buffer.from(file.data).toString("base64"), branch });
    if (![200, 201].includes(put.status)) throw new Error(`Offsite upload failed for ${file.name} (${put.status}).`);
    const check = await gh(token, "GET", `/repos/${REPO}/contents/${remotePath}?ref=${encodeURIComponent(branch)}`);
    if (check.status !== 200) throw new Error(`Offsite verification failed for ${file.name}.`);
    let remoteBytes;
    if (check.body?.content) remoteBytes = Buffer.from(check.body.content, "base64");
    else {
      const raw = await fetch(check.body.download_url, { headers: { Authorization: `Bearer ${token}`, "User-Agent": "studiocannelle-backup" } });
      if (!raw.ok) throw new Error(`Offsite download verification failed for ${file.name}.`);
      remoteBytes = Buffer.from(await raw.arrayBuffer());
    }
    if (th(remoteBytes) !== th(file.data)) throw new Error(`Offsite checksum mismatch for ${file.name}.`);
    uploaded.push({ path: remotePath, sha256: th(file.data), verified: true });
  }
  return uploaded;
}

async function pruneLocal() {
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  let removed = 0;
  for (const name of await readdir(BACKUP_DIR)) {
    const match = name.match(/^(?:crm|storage)-(\d{8})T\d{6}Z\./);
    if (!match) continue;
    const date = new Date(`${match[1].slice(0,4)}-${match[1].slice(4,6)}-${match[1].slice(6,8)}T00:00:00Z`).getTime();
    if (date < cutoff) { await rm(path.join(BACKUP_DIR, name), { force: true }); removed += 1; }
  }
  return removed;
}

async function main() {
  await mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const backupKey = await key();
  if (backupKey.length !== 32) throw new Error("Backup key must be 32 bytes.");
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const db = await backupDatabase(stamp, backupKey);
  const storage = await backupStorage(stamp, backupKey);
  const creds = await githubToken();
  let offsite = { skipped: true };
  if (creds) {
    const branch = await ensureRepo(creds.token);
    const uploaded = await uploadOffsite(creds.token, branch, stamp, [
      { name: db.backupFile, data: db.encrypted },
      { name: db.manifestFile, data: await readFile(path.join(BACKUP_DIR, db.manifestFile)) },
      { name: storage.backupFile, data: storage.encrypted },
      { name: storage.manifestFile, data: await readFile(path.join(BACKUP_DIR, storage.manifestFile)) },
    ]);
    offsite = { skipped: false, repository: REPO, branch, uploaded };
  }
  const prunedLocal = await pruneLocal();
  const summary = {
    ranAt: now.toISOString(), backupDir: BACKUP_DIR,
    database: { file: db.backupFile, manifest: db.manifestFile, restoreVerification: db.manifest.restoreVerification, tables: db.manifest.tableCount, migrations: db.manifest.migrationCount, totalRows: db.manifest.restoreVerification.totalRows },
    storage: { file: storage.backupFile, manifest: storage.manifestFile, restoreVerification: storage.manifest.restoreVerification, files: storage.manifest.fileCount, callAudioCount: storage.manifest.callAudioCount },
    offsite, prunedLocal,
  };
  await writeFile(path.join(ROOT, "logs", "backup-last.json"), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => { console.error(error instanceof Error ? error.message : "Daily backup failed."); process.exitCode = 1; });
