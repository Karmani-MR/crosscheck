/**
 * What a command-line AI tool must describe to be usable here.
 * A provider is pure data plus parsing. It never starts a process, so it can
 * be tested with plain strings. See docs/ADDING_A_PROVIDER.md.
 */
export interface Provider {
  /** Stable, lower-case. Used in saved data, so do not rename it. */
  id: string;
  name: string;
  /** Executable names to look for, without an extension. */
  binaries: string[];
  /** Folder inside a Mac app that brings the tool along. It is on no PATH. */
  macApp?: string;
  /** Found in what the real tool prints for `--version`, so another program is not taken for it. */
  identity: RegExp;
  installUrl: string;
  /** Command the user runs in a terminal to sign in. Shown, never executed. */
  signInCommand: string;
  /** 'cloud' work can continue after the local process is gone. */
  runsIn: 'local' | 'cloud';
  /**
   * 'enforced': our flags remove the tools that could change anything or read your files.
   * 'not-enforceable': the tool offers no such switch. The UI must say so.
   */
  readOnly: 'enforced' | 'not-enforceable';
  /**
   * 'schema': the tool can be held to a JSON Schema, passed as `schemaFile`.
   * 'prompt': we ask for the format in the text and check what comes back.
   */
  structure: 'schema' | 'prompt';
  /** A quick, free command that reports whether the user is signed in. */
  auth: { args: string[]; read(result: ExecResult): AuthState };
  /** Models to offer in the picker: a fixed list, or a free command that lists them. */
  models?: readonly Model[] | { args: string[]; read(result: ExecResult): Model[] };
  /**
   * Arguments for one run. The prompt is always sent on standard input, so it
   * is deliberately not available here. Never read note content in this method.
   */
  args(options: RunOptions): string[];
  /** Called once per run. Turns each stdout line into events. */
  parser(): (line: string) => ProviderEvent[];
}

export interface Model { id: string; name: string }
export type AuthState = 'signed-in' | 'signed-out' | 'unknown';
export interface ExecResult { code: number | null; stdout: string; stderr: string }
export interface RunOptions {
  model?: string;
  timeoutSeconds: number;
  /** Set only when `structure` is 'schema' and the caller wants a structured reply. */
  schemaFile?: string;
}

export type FailureReason = 'signed-out' | 'needs-you' | 'failed';
export type ProviderEvent =
  | { type: 'session'; id: string; url?: string }
  /** The whole answer so far, not a delta. */
  | { type: 'answer'; text: string }
  | { type: 'activity'; label: string }
  /** The provider confirmed that nothing is left running in the cloud, however it ended. */
  | { type: 'remote-ended' }
  | { type: 'end'; ok: true }
  | { type: 'end'; ok: false; reason: FailureReason; message: string };

export interface Session { id: string; url?: string }

/** The only ways a run can finish. 'answered' needs both text and the provider's own end signal. */
export type Outcome =
  | { status: 'answered'; text: string; session?: Session }
  | {
      status: 'missing' | 'signed-out' | 'needs-you' | 'failed' | 'timed-out' | 'stopped';
      message: string;
      /** Text received before it ended. Never present it as a finished answer. */
      partial: string;
      session?: Session;
      /** Cloud work may still be running. Do not retry without checking. */
      mayStillBeRunning: boolean;
    };

export function json(line: string): Record<string, any> | undefined {
  if (!line.startsWith('{')) return;
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' ? value : undefined;
  } catch { return; }
}
