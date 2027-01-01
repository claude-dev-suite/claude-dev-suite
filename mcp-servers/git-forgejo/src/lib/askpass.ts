// SPDX-License-Identifier: MIT

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { registerSecret } from "./errors.js";

export interface AskpassHandle {
  dir: string;
  scriptPath: string;
  env: Record<string, string>;
  cleanup: () => void;
}

const ASKPASS_SCRIPT = `#!/bin/sh
case "\${1:-}" in
  *Username*|*username*) printf '%s\\n' "oauth2" ;;
  *) printf '%s\\n' "$GIT_FORGEJO_MCP_ASKPASS_TOKEN" ;;
esac
`;

export function createAskpass(token: string): AskpassHandle {
  registerSecret(token);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "git-forgejo-askpass-"));
  try {
    fs.chmodSync(dir, 0o700);
    const scriptPath = path.join(dir, "askpass.sh");
    fs.writeFileSync(scriptPath, ASKPASS_SCRIPT, { encoding: "utf8", mode: 0o700 });
    fs.chmodSync(scriptPath, 0o700);
    return {
      dir,
      scriptPath,
      env: {
        GIT_ASKPASS: scriptPath,
        GIT_FORGEJO_MCP_ASKPASS_TOKEN: token,
        GIT_TERMINAL_PROMPT: "0",
      },
      cleanup: () => {
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
