import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnRunner, setRawRunner, type RawRunOptions, type RawRunResult } from "../src/lib/exec.js";
import { setHttpFetch } from "../src/lib/broker.js";

export interface GitCall {
  bin: string;
  args: string[];
  subArgs: string[];
  sub: string;
  joined: string;
  opts: RawRunOptions;
}

type Reply = Partial<RawRunResult> | ((call: GitCall) => Partial<RawRunResult>);
export type GitRoute = [RegExp | string, Reply];

export const defaultReply = (r: Partial<RawRunResult> = {}): RawRunResult => ({
  stdout: "",
  stderr: "",
  exitCode: 0,
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  ...r,
});

export function fakeGit(routes: GitRoute[]) {
  const calls: GitCall[] = [];
  setRawRunner(async (bin, args, opts) => {
    const subArgs = args[0] === "-c" && args[2] === "-c" ? args.slice(4) : [...args];
    const call: GitCall = { bin, args, subArgs, sub: subArgs.join(" "), joined: args.join(" "), opts };
    calls.push(call);
    for (const [pattern, reply] of routes) {
      const hit =
        typeof pattern === "string"
          ? call.sub === pattern || call.sub.startsWith(pattern + " ")
          : pattern.test(call.sub) || pattern.test(call.joined);
      if (hit) return defaultReply(typeof reply === "function" ? reply(call) : reply);
    }
    return defaultReply({ exitCode: 1, stderr: `fake git: no route for '${call.sub}'` });
  });
  return {
    calls,
    find: (re: RegExp) => calls.filter((c) => re.test(c.sub)),
    pushCalls: () => calls.filter((c) => c.subArgs[0] === "push"),
  };
}

export function body(result: { content: Array<{ text: string }>; isError?: boolean }): Record<string, any> {
  return JSON.parse(result.content[0].text);
}

const MANAGED_ENV = [
  "GIT_FORGEJO_BROKER_URL",
  "GIT_FORGEJO_BROKER_TOKEN",
  "GIT_FORGEJO_BROKER_TOKEN_FILE",
  "GIT_FORGEJO_PROJECT",
  "GIT_FORGEJO_BROKER_TIMEOUT_MS",
  "FORGEJO_URL",
  "FORGEJO_TOKEN",
  "FORGEJO_TOKEN_FILE",
  "GIT_MCP_ALLOWED_ROOTS",
  "GIT_MCP_ALLOW_FORCE",
  "GIT_MCP_TIMEOUT_MS",
  "GIT_MCP_MAX_OUTPUT_BYTES",
] as const;

export function createTestSandbox() {
  const savedEnv = new Map<string, string | undefined>();
  const tempDirs: string[] = [];
  const askpassDirs = new Set<string>();
  let prevRunner: ReturnType<typeof setRawRunner> | undefined;

  return {
    askpassDirs,
    tempDirs,
    trackAskpassDir(dir: string) { askpassDirs.add(dir); },
    mkdtemp(prefix: string) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
      tempDirs.push(dir);
      return dir;
    },
    setup() {
      for (const key of MANAGED_ENV) {
        savedEnv.set(key, process.env[key]);
        delete process.env[key];
      }
      prevRunner = setRawRunner(spawnRunner);
    },
    teardown() {
      for (const key of MANAGED_ENV) {
        const val = savedEnv.get(key);
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
      setRawRunner(prevRunner ?? spawnRunner);
      setHttpFetch(null);
      for (const dir of tempDirs.splice(0).reverse()) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    assertAskpassCleaned() {
      for (const dir of askpassDirs) {
        expect(fs.existsSync(dir)).toBe(false);
      }
      askpassDirs.clear();
    },
  };
}
