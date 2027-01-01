// SPDX-License-Identifier: MIT

import { spawn } from "child_process";
import { GitMcpError, scrubSecrets } from "./errors.js";

export { GitMcpError } from "./errors.js";
export type { GitMcpErrorCode } from "./errors.js";

export type KeepMode = "head" | "tail";

export interface RawRunOptions {
  cwd: string;
  timeoutMs: number;
  maxBytes: number;
  keep: KeepMode;
  stdin?: string;
  env?: NodeJS.ProcessEnv;
}

export interface RawRunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  spawnError?: NodeJS.ErrnoException;
}

export type RawRunner = (bin: string, args: string[], opts: RawRunOptions) => Promise<RawRunResult>;

class CappedBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  constructor(private readonly max: number, private readonly keep: KeepMode) {}

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    if (this.keep === "head") {
      if (this.size >= this.max) {
        this.truncated = true;
        return;
      }
      const room = this.max - this.size;
      if (chunk.length > room) {
        this.chunks.push(chunk.subarray(0, room));
        this.size += room;
        this.truncated = true;
      } else {
        this.chunks.push(chunk);
        this.size += chunk.length;
      }
      return;
    }
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (this.size > this.max) this.compact();
  }

  private compact(): void {
    if (this.size <= this.max) return;
    const all = Buffer.concat(this.chunks);
    this.chunks = [all.subarray(all.length - this.max)];
    this.size = this.max;
    this.truncated = true;
  }

  toString(): string {
    if (this.keep === "tail") this.compact();
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

export const spawnRunner: RawRunner = (bin, args, opts) =>
  new Promise((resolve) => {
    const out = new CappedBuffer(opts.maxBytes, opts.keep);
    const err = new CappedBuffer(opts.maxBytes, opts.keep);
    let timedOut = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    let child;
    try {
      child = spawn(bin, args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      resolve({
        stdout: "",
        stderr: "",
        exitCode: null,
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        spawnError: e as NodeJS.ErrnoException,
      });
      return;
    }

    const finish = (exitCode: number | null, spawnError?: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        stdout: out.toString(),
        stderr: err.toString(),
        exitCode,
        timedOut,
        stdoutTruncated: out.truncated,
        stderrTruncated: err.truncated,
        spawnError,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* already exited */ }
      killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* already exited */ }
      }, 2_000);
      killTimer.unref();
    }, opts.timeoutMs);
    timer.unref();

    child.stdout?.on("data", (c: Buffer) => out.push(c));
    child.stderr?.on("data", (c: Buffer) => err.push(c));
    child.on("error", (e: NodeJS.ErrnoException) => finish(null, e));
    child.on("close", (code) => finish(code));

    if (child.stdin) {
      child.stdin.on("error", () => { /* child exited before reading stdin */ });
      if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
      else child.stdin.end();
    }
  });

let rawRunner: RawRunner = spawnRunner;

export function setRawRunner(runner: RawRunner): RawRunner {
  const prev = rawRunner;
  rawRunner = runner;
  return prev;
}

export interface RunGitOptions {
  cwd?: string;
  timeoutMs?: number;
  maxBytes?: number;
  keep?: KeepMode;
  stdin?: string;
  allowNonZero?: boolean;
  env?: NodeJS.ProcessEnv;
  secrets?: string[];
  bin?: string;
}

export interface RunGitResult extends RawRunResult {
  command: string;
  durationMs: number;
}

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = raw === undefined ? NaN : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export async function runGit(repoDir: string, args: string[], opts: RunGitOptions = {}): Promise<RunGitResult> {
  const bin = opts.bin ?? "git";
  const fullArgs = ["-c", `safe.directory=${repoDir}`, "-c", "credential.helper=", ...args];
  const timeoutMs = opts.timeoutMs ?? boundedInt(process.env.GIT_MCP_TIMEOUT_MS, 120_000, 1_000, 1_800_000);
  const maxBytes = opts.maxBytes ?? boundedInt(process.env.GIT_MCP_MAX_OUTPUT_BYTES, 262_144, 4_096, 16 * 1024 * 1024);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    ...(opts.env ?? {}),
  };
  const secrets = [
    ...(opts.secrets ?? []),
    ...(opts.env?.GIT_FORGEJO_MCP_ASKPASS_TOKEN ? [opts.env.GIT_FORGEJO_MCP_ASKPASS_TOKEN] : []),
  ];
  const started = Date.now();
  const raw = await rawRunner(bin, fullArgs, {
    cwd: opts.cwd ?? repoDir,
    timeoutMs,
    maxBytes,
    keep: opts.keep ?? "tail",
    stdin: opts.stdin,
    env,
  });

  const clean = (s: string) => scrubSecrets(s, secrets);
  const command = clean([bin, ...fullArgs].join(" "));
  const result: RunGitResult = {
    ...raw,
    stdout: clean(raw.stdout),
    stderr: clean(raw.stderr),
    command,
    durationMs: Date.now() - started,
  };

  if (raw.spawnError) {
    if (raw.spawnError.code === "ENOENT") {
      throw new GitMcpError("GIT_NOT_FOUND", "The 'git' executable was not found on PATH.", {
        command: result.command,
      });
    }
    throw new GitMcpError("GIT_FAILED", `Could not start git: ${clean(raw.spawnError.message)}`, {
      command: result.command,
    });
  }

  if (raw.timedOut) {
    throw new GitMcpError("TIMEOUT", `git command timed out after ${timeoutMs} ms and was killed.`, {
      command: result.command,
      timeoutMs,
      partialStdout: result.stdout.slice(-2000),
      partialStderr: result.stderr.slice(-4000),
    });
  }

  if (raw.exitCode !== 0 && !opts.allowNonZero) {
    const stderrTail = result.stderr.trim().slice(-4000);
    const firstLine = stderrTail.split(/\r?\n/).filter(Boolean).pop() ?? "";
    throw new GitMcpError("GIT_FAILED", (firstLine || `git exited with code ${raw.exitCode}`).slice(0, 1000), {
      command: result.command,
      exitCode: result.exitCode,
      stderr: stderrTail,
      stdout: result.stdout.trim().slice(-2000) || undefined,
      stderr_truncated: result.stderrTruncated,
    });
  }
  return result;
}
