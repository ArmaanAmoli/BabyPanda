import { spawn } from 'child_process';
import { createWriteStream } from 'fs';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Locates a ripgrep binary for the grep tool.
 *
 * Resolution order:
 *   1. `BABYPANDA_RG_PATH` env var (explicit override; must exist)
 *   2. `rg` on PATH
 *   3. `~/.babypanda/bin/rg` (a previous download)
 *   4. one-time download of a pinned ripgrep release from GitHub into
 *      `~/.babypanda/bin` (the binary is cached there, so this happens at
 *      most once per machine)
 *
 * The result is cached for the lifetime of the process.
 */

const RIPGREP_VERSION = '15.1.0';
const BIN_DIR = path.join(os.homedir(), '.babypanda', 'bin');
const EXE = process.platform === 'win32' ? 'rg.exe' : 'rg';

const PLATFORMS: Record<string, { triple: string; ext: 'tar.gz' | 'zip' }> = {
  'linux-x64': { triple: 'x86_64-unknown-linux-musl', ext: 'tar.gz' },
  'linux-arm64': { triple: 'aarch64-unknown-linux-gnu', ext: 'tar.gz' },
  'darwin-x64': { triple: 'x86_64-apple-darwin', ext: 'tar.gz' },
  'darwin-arm64': { triple: 'aarch64-apple-darwin', ext: 'tar.gz' },
  'win32-x64': { triple: 'x86_64-pc-windows-msvc', ext: 'zip' },
};

function cachedBinary(): string | null {
  const candidate = path.join(BIN_DIR, EXE);
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return candidate;
  } catch {
    return null;
  }
}

function probeOnPath(): Promise<boolean> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('rg', ['--version'], { stdio: 'ignore' });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(false);
    }, 5_000);
    child.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}: ${stderr.trim()}`));
    });
  });
}

async function downloadAndExtract(): Promise<string> {
  const platform = PLATFORMS[`${process.platform}-${process.arch}`];
  if (!platform) {
    throw new Error(
      `no prebuilt ripgrep for ${process.platform}-${process.arch}. Install it manually (https://github.com/BurntSushi/ripgrep#installation).`,
    );
  }
  const filename = `ripgrep-${RIPGREP_VERSION}-${platform.triple}.${platform.ext}`;
  const url = `https://github.com/BurntSushi/ripgrep/releases/download/${RIPGREP_VERSION}/${filename}`;
  const archive = path.join(BIN_DIR, filename);
  const extractDir = path.join(BIN_DIR, `ripgrep-${RIPGREP_VERSION}-${platform.triple}`);
  const target = path.join(BIN_DIR, EXE);

  await fs.promises.mkdir(BIN_DIR, { recursive: true });

  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  const out = createWriteStream(archive);
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!out.write(Buffer.from(value))) {
      await new Promise<void>((resolve) => out.once('drain', resolve));
    }
  }
  await new Promise<void>((resolvePromise, reject) => {
    out.once('error', reject);
    out.end(resolvePromise);
  });

  // tar handles both .tar.gz and (bsdtar on modern Windows) .zip archives.
  await run('tar', [platform.ext === 'zip' ? '-xf' : '-xzf', archive, '-C', BIN_DIR]);

  await fs.promises.rename(path.join(extractDir, EXE), target);
  if (process.platform !== 'win32') await fs.promises.chmod(target, 0o755);
  await fs.promises.rm(archive, { force: true });
  await fs.promises.rm(extractDir, { recursive: true, force: true });
  return target;
}

let resolved: Promise<string> | null = null;

export function resolveRipgrep(): Promise<string> {
  resolved ??= (async () => {
    if (process.env.BABYPANDA_RG_PATH) {
      const override = process.env.BABYPANDA_RG_PATH;
      if (fs.existsSync(override)) return override;
      throw new Error(`BABYPANDA_RG_PATH points at a missing file: ${override}`);
    }
    if (await probeOnPath()) return 'rg';
    const cached = cachedBinary();
    if (cached) return cached;
    try {
      return await downloadAndExtract();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `ripgrep (rg) is required but is not on PATH and could not be downloaded automatically: ${detail}. ` +
          `Install ripgrep (https://github.com/BurntSushi/ripgrep#installation), or set BABYPANDA_RG_PATH to an existing binary.`,
        { cause: error },
      );
    }
  })();
  // Do not cache failures: a transient network error should not permanently
  // break the tool for the lifetime of the process.
  resolved.catch(() => {
    resolved = null;
  });
  return resolved;
}
