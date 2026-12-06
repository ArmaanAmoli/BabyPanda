import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
import { DEFAULT_SEARCH_LIMIT, type GrepToolInput } from '@baby-panda/types';
import { resolveRipgrep } from './ripgrep';

export interface GrepResult {
  /** Matching lines (`path:line:content`), possibly truncated — see `outputFile` and `truncated`. */
  stdout: string;
  stderr: string;
  exitCode: number | null;
  /** Number of matching lines returned (before any output-file spill). */
  matches: number;
  /** True when output was capped at 50 KB, the match limit stopped the search, or it timed out. */
  truncated: boolean;
  /** Set when stdout exceeded 50 KB: path to a file holding the full output. */
  outputFile?: string;
}

/** Caps so a single search can never flood the model's context window. */
export const GREP_MAX_OUTPUT_BYTES = 50 * 1024;
const GREP_TIMEOUT_MS = 60_000;
/** Spill files older than this are removed the next time a spill happens. */
export const GREP_SPILL_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function toolOutputDir(): string {
  return path.join(os.tmpdir(), 'babypanda', 'tool');
}

const SPILL_FILE_PATTERN = /^grep-\d+-[0-9a-f]+\.txt$/;

/**
 * Best-effort removal of spill files older than `GREP_SPILL_MAX_AGE_MS`. The
 * freshly created file is never a target (its mtime is now), and no failure
 * here may break the grep itself, so everything is swallowed. Runs at most
 * once per spill (only when the byte cap is first hit).
 */
function sweepOldSpillFiles(): void {
  try {
    const cutoff = Date.now() - GREP_SPILL_MAX_AGE_MS;
    for (const entry of fs.readdirSync(toolOutputDir())) {
      if (!SPILL_FILE_PATTERN.test(entry)) continue;
      try {
        const full = path.join(toolOutputDir(), entry);
        if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
      } catch {
        // Ignore per-file failures (already gone, permissions, ...).
      }
    }
  } catch {
    // Directory missing or unreadable: nothing to sweep.
  }
}

/**
 * Buffers whole lines and hands them to `onLine`. Splits incrementally so a
 * chunk boundary never cuts a multi-byte character or a line in half.
 */
class LineSplitter {
  private pending = '';
  private readonly decoder = new StringDecoder('utf8');

  constructor(private readonly onLine: (line: string) => void) {}

  push(chunk: Buffer): void {
    this.pending += this.decoder.write(chunk);
    let index = this.pending.indexOf('\n');
    while (index !== -1) {
      const line = this.pending.slice(0, index);
      this.pending = this.pending.slice(index + 1);
      this.onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
      index = this.pending.indexOf('\n');
    }
  }

  flush(): void {
    const rest = this.pending + this.decoder.end();
    this.pending = '';
    const line = rest.endsWith('\r') ? rest.slice(0, -1) : rest;
    if (line.length > 0) this.onLine(line);
  }
}

/**
 * ripgrep-backed content search.
 *
 * Exit codes follow ripgrep: 0 = matches found, 1 = no matches, 2 = error.
 * The result is capped two ways: at `limit` matching lines (the search is
 * stopped once `limit` matches have been seen) and at 50 KB of output — past
 * that, the remainder is streamed to a temp file whose path is reported back
 * to the caller so the model can read the full output with the `read` tool.
 */
export async function grep(input: GrepToolInput): Promise<GrepResult> {
  if (!input.pattern || input.pattern.length === 0) {
    throw new Error('grep: pattern must not be empty');
  }
  const literal = input.literal ?? false;
  const caseSensitive = input.caseSensitive ?? true;
  const limit =
    input.limit !== undefined && Number.isFinite(input.limit)
      ? Math.max(1, Math.floor(input.limit))
      : DEFAULT_SEARCH_LIMIT;

  const searchPath = input.path?.trim() ? input.path : '.';
  const resolvedPath = path.resolve(searchPath);
  try {
    await fs.promises.stat(resolvedPath);
  } catch {
    throw new Error(`grep: path not found: ${resolvedPath}`);
  }

  const rg = await resolveRipgrep();

  const args = [
    '--no-config',
    '--no-heading',
    '--line-number',
    '--with-filename',
    '--color',
    'never',
    '--hidden',
    '--glob',
    '!**/.git/**',
  ];
  if (literal) args.push('--fixed-strings');
  if (!caseSensitive) args.push('--ignore-case');
  if (input.include) args.push('--glob', input.include);
  // `--` keeps a pattern that starts with `-` from being read as a flag.
  args.push('-e', input.pattern, '--', searchPath);

  return new Promise<GrepResult>((resolvePromise, reject) => {
    const child = spawn(rg, args, { stdio: ['ignore', 'pipe', 'pipe'] });

    const headLines: string[] = [];
    let headBytes = 0;
    let matchCount = 0;
    let stderr = '';
    let hitLimit = false;
    let timedOut = false;
    let outputFile: string | undefined;
    let spillStream: fs.WriteStream | undefined;
    let spillDone: Promise<void> | undefined;
    let spillFailed = false;
    let killRequested = false;

    const toolOutputPath = () =>
      path.join(toolOutputDir(), `grep-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.txt`);

    const spill = (line: string) => {
      if (!spillStream) {
        fs.mkdirSync(toolOutputDir(), { recursive: true });
        // Opportunistic hygiene: spills older than 24 h are deleted while
        // creating a new spill file.
        sweepOldSpillFiles();
        outputFile = toolOutputPath();
        spillStream = fs.createWriteStream(outputFile, 'utf8');
        spillDone = new Promise<void>((resolveDone, rejectDone) => {
          spillStream!.once('error', rejectDone);
          spillStream!.once('finish', resolveDone);
        });
        for (const head of headLines) spillStream.write(`${head}\n`);
      }
      spillStream.write(`${line}\n`);
    };

    const handleLine = (line: string) => {
      if (matchCount >= limit) {
        // One line past the limit: there is definitely more to find.
        hitLimit = true;
        stopChild('limit');
        return;
      }
      matchCount += 1;
      const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
      if (spillStream || headBytes + lineBytes > GREP_MAX_OUTPUT_BYTES) {
        spill(line);
        return;
      }
      headLines.push(line);
      headBytes += lineBytes;
    };

    let killMode: 'limit' | 'timeout' | undefined;
    const stopChild = (mode: 'limit' | 'timeout') => {
      killMode = mode;
      if (killRequested) return;
      killRequested = true;
      child.kill('SIGTERM');
    };

    const timer = setTimeout(() => {
      timedOut = true;
      stopChild('timeout');
    }, GREP_TIMEOUT_MS);

    const splitter = new LineSplitter(handleLine);
    child.stdout.on('data', (chunk: Buffer) => splitter.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.once('error', (error) => {
      if (spillStream) spillStream.destroy();
      clearTimeout(timer);
      reject(new Error(`failed to run ripgrep: ${error.message}`));
    });

    child.once('close', (code) => {
      clearTimeout(timer);
      splitter.flush();
      if (killMode === 'limit') hitLimit = true;
      if (killMode === 'timeout' || timedOut) {
        timedOut = true;
        stderr += `${stderr && !stderr.endsWith('\n') ? '\n' : ''}grep stopped: exceeded the ${GREP_TIMEOUT_MS}ms timeout\n`;
      }

      const buildResult = (): GrepResult => {
        const notices: string[] = [];
        if (outputFile) {
          notices.push(
            `[grep output capped at 50 KB — the full output was written to ${outputFile}. ` +
              `Use the read tool (with offset and limit) or the grep tool on that path to view the full output.]`,
          );
        } else if (spillFailed) {
          notices.push(
            '[grep output exceeded 50 KB but could not be written to a temp file; only the first 50 KB are shown.]',
          );
        }
        if (hitLimit) {
          notices.push(
            `[grep stopped after the configured limit of ${limit} matching lines. Narrow the pattern or raise the limit to see more.]`,
          );
        }
        let stdout = headLines.length > 0 ? `${headLines.join('\n')}\n` : '';
        if (notices.length > 0) stdout += `${notices.join('\n')}\n`;
        return {
          stdout,
          stderr,
          exitCode: code,
          matches: matchCount,
          truncated: Boolean(outputFile) || spillFailed || hitLimit || timedOut,
          ...(outputFile ? { outputFile } : {}),
        };
      };

      if (spillStream) {
        spillStream.end();
        spillDone
          ?.then(() => resolvePromise(buildResult()))
          .catch((error) => {
            stderr += `\ngrep: failed to write full output file: ${error instanceof Error ? error.message : String(error)}\n`;
            outputFile = undefined;
            spillFailed = true;
            resolvePromise(buildResult());
          });
      } else {
        resolvePromise(buildResult());
      }
    });
  });
}
