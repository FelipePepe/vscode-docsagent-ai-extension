import { execFile } from 'node:child_process';

/** ExecResult is the outcome of one command. */
export interface ExecResult {
  stdout: string;
  stderr: string;
  /** ok reports whether the command exited zero. */
  ok: boolean;
}

/** ExecOptions controls one invocation. */
export interface ExecOptions {
  cwd: string;
  /** Milliseconds before the child is killed. */
  timeoutMs?: number;
  /** Bytes of stdout to accept before the child is killed. */
  maxBuffer?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
// Repository history can be large: `git log` over a decade of commits runs to
// several megabytes, and the default 1MB ceiling truncates it into a parse
// error rather than an obvious failure.
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * run executes a command and captures its output.
 *
 * It never uses a shell: arguments go to the process verbatim, so a branch
 * name or a path containing spaces, quotes or semicolons stays one argument
 * instead of becoming shell syntax.
 *
 * A non-zero exit is a result, not an exception. Several probes here ask
 * questions whose negative answer is ordinary — "is this a repository", "does
 * this ref exist" — and those must not need a try/catch at every call site.
 */
export async function run(
  file: string,
  args: readonly string[],
  options: ExecOptions,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
        env: sanitizedEnv(),
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        resolve({
          stdout: stdout.toString(),
          stderr: stderr.toString(),
          ok: !error,
        });
      },
    );
  });
}

/**
 * sanitizedEnv builds the environment child processes run under.
 *
 * Git reads a great deal from the environment, and inheriting it wholesale
 * makes output depend on the machine: a localised locale rewrites the words
 * this code matches on, a pager blocks waiting for a terminal that is not
 * there, and a configured credential helper can turn a read into a network
 * prompt. Pinning these keeps parsing deterministic.
 */
function sanitizedEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    LC_ALL: 'C',
    LANG: 'C',
  };
}
