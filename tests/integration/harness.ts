import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createServer } from "node:net";

export interface Harness {
  baseUrl: string;
  runDir: string;
  adminEmail: string;
  adminPassword: string;
  stop: () => Promise<void>;
}

function platformAsset(tag: string): string {
  const plat = process.platform;
  const arch = process.arch;
  if (plat === "linux" && arch === "x64") return `mantisbase_${tag}_linux-x86_64.zip`;
  if (plat === "linux" && arch === "arm64") return `mantisbase_${tag}_linux-aarch64.zip`;
  if (plat === "darwin") return `mantisbase_${tag}_darwin-aarch64.zip`;
  if (plat === "win32" && arch === "arm64") return `mantisbase_${tag}_windows-aarch64.zip`;
  if (plat === "win32") return `mantisbase_${tag}_windows-x86_64.zip`;
  throw new Error(`unsupported platform ${plat}/${arch}`);
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (!addr || typeof addr === "string") {
        s.close();
        reject(new Error("no port"));
        return;
      }
      const port = addr.port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

async function download(url: string, dest: string): Promise<void> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`download failed ${res.status} ${url}`);
  await pipeline(res.body as unknown as NodeJS.ReadableStream, createWriteStream(dest));
}

async function unzip(zip: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  if (process.platform === "win32") {
    await run("powershell", ["-Command", `Expand-Archive -Force '${zip}' '${dest}'`]);
  } else {
    await run("unzip", ["-o", zip, "-d", dest]);
  }
}

function run(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "inherit", cwd: opts.cwd, env: opts.env });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

async function waitOk(url: string, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout waiting for ${url}`);
}

export async function startHarness(opts: { disableScripting?: boolean } = {}): Promise<Harness> {
  const tag = process.env.MB_TEST_VERSION || "v0.5.0-alpha.2";
  const runDir = await mkdtemp(join(tmpdir(), "mantis-sdk-"));
  await mkdir(join(runDir, "bin"), { recursive: true });
  if (process.env.MB_TEST_BIN) {
    const src = process.env.MB_TEST_BIN;
    const dest = join(runDir, "bin", process.platform === "win32" ? "mantisbase.exe" : "mantisbase");
    await cp(src, dest);
  } else {
    const asset = platformAsset(tag);
    const url = `https://github.com/allankoechke/mantisbase/releases/download/${tag}/${asset}`;
    const zipPath = join(runDir, asset);
    await download(url, zipPath);
    await unzip(zipPath, join(runDir, "bin"));
  }

  const dataDir = join(runDir, "data");
  const scriptsDir = join(runDir, "scripts");
  const migrationsDir = join(runDir, "migrations");
  const publicDir = join(runDir, "public");
  await mkdir(dataDir, { recursive: true });
  await mkdir(scriptsDir, { recursive: true });
  await mkdir(migrationsDir, { recursive: true });
  await mkdir(publicDir, { recursive: true });

  const fixtureRoot = join(import.meta.dirname, "scripts");
  await cp(fixtureRoot, scriptsDir, { recursive: true });
  if (!opts.disableScripting) {
    await cp(join(import.meta.dirname, "migrations"), migrationsDir, { recursive: true });
  }

  const bin = join(runDir, "bin", process.platform === "win32" ? "mantisbase.exe" : "mantisbase");
  try {
    await chmod(bin, 0o755);
  } catch {
    /* windows */
  }

  const adminEmail = "admin@example.com";
  const adminPassword = "sdk-test-password-1";
  const env = {
    ...process.env,
    MB_JWT_SECRET: "sdk-integration-test-secret-key-32b",
  };

  await run(bin, ["--data-dir", dataDir, "admins", "--add", adminEmail, adminPassword], { env });

  const port = await freePort();
  const args = [
    "--data-dir", dataDir,
    "--scripts-dir", scriptsDir,
    "--migrations-dir", migrationsDir,
    "--public-dir", publicDir,
  ];
  if (opts.disableScripting) args.push("--disable-scripting");
  args.push(
    "serve",
    "--host", "127.0.0.1",
    "--port", String(port),
    "--skip-admin-setup",
  );

  const logPath = join(runDir, "server.log");
  const log = createWriteStream(logPath);
  const child: ChildProcess = spawn(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitOk(`${baseUrl}/api/v1/health`);
    if (!opts.disableScripting) await waitOk(`${baseUrl}/api/v1/custom/health`);
  } catch (err) {
    child.kill("SIGTERM");
    throw err;
  }

  return {
    baseUrl,
    runDir,
    adminEmail,
    adminPassword,
    stop: async () => {
      child.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      await rm(runDir, { recursive: true, force: true });
    },
  };
}

export async function writeMarker(path: string, text: string): Promise<void> {
  await writeFile(path, text);
}
