import { execFile, spawn } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT = 600_000; // 10 minutes
const DEFAULT_MAX_BUFFER = 50 * 1024 * 1024; // 50 MB

interface RunCommandOptions {
  args?: string[];
  timeout?: number;
  maxBuffer?: number;
  /** Written to the child's stdin, which is then closed. */
  input?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** A failed command; keeps the full stdout for callers that report via it. */
export class CommandError extends Error {
  constructor(message: string, public stdout: string) {
    super(message);
    this.name = "CommandError";
  }
}

export async function runCommand(
  command: string,
  options: RunCommandOptions = {}
): Promise<{ stdout: string; stderr: string }> {
  const {
    args = [],
    timeout = DEFAULT_TIMEOUT,
    maxBuffer = DEFAULT_MAX_BUFFER,
    input,
    cwd,
    env,
  } = options;

  try {
    const pending = execFileAsync(command, args, { timeout, maxBuffer, cwd, env });
    if (input !== undefined) {
      pending.child.stdin?.end(input);
    }
    return await pending;
  } catch (error: unknown) {
    const err = error as {
      code?: number | string;
      killed?: boolean;
      signal?: string;
      stderr?: string;
      stdout?: string;
      message?: string;
    };

    const timedOut = err.killed === true || err.signal === "SIGTERM";
    const reason = timedOut
      ? `timed out after ${Math.round(timeout / 1000)}s`
      : `exit code ${err.code ?? "unknown"}`;

    const detail =
      tail(err.stderr) || tail(err.stdout) || err.message || "no output";

    throw new CommandError(`Command "${command}" failed (${reason}):\n${detail}`, err.stdout ?? "");
  }
}

function tail(text: string | undefined, lines = 20): string {
  if (!text) return "";
  return text.split("\n").slice(-lines).join("\n").trim();
}

// Runs a command with stdio inherited from the parent, so the child writes
// its progress (e.g. yt-dlp's progress bar) directly to the terminal.
// No timeout — caller can Ctrl-C. Resolves on exit 0, rejects otherwise.
export async function runCommandInherit(
  command: string,
  args: string[]
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });

    child.on("error", (err) => {
      reject(new Error(`Failed to start "${command}": ${err.message}`));
    });

    child.on("exit", (code, signal) => {
      if (signal) {
        reject(new Error(`Command "${command}" killed by signal ${signal}`));
      } else if (code !== 0) {
        reject(new Error(`Command "${command}" exited with code ${code}`));
      } else {
        resolve();
      }
    });
  });
}
