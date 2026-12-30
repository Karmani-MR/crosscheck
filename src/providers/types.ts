/** What the rest of the app may know about any AI, built in or added by the user. */
export interface Ai {
  /** Stable, lower-case. Used in saved data, so do not rename it. */
  id: string;
  name: string;
  /** Where it runs and where the text goes, without a full stop. Shown as it is. */
  where: string;
  /** 'cloud' work can continue after the local process is gone, and can be looked up there. */
  runsIn: 'local' | 'cloud';
  /** What we cannot prevent it from doing, in a sentence to show. Empty when our flags remove every tool that could change anything or read your files. */
  limits: string;
  /** What is sent besides the text on screen, in a sentence to show. */
  adds: string;
  /**
   * 'schema': the tool can be held to a JSON Schema, passed as `schemaFile`.
   * 'prompt': we ask for the format in the text and check what comes back.
   */
  structure: 'schema' | 'prompt';
  /** 'default': it has one of its own. 'needed': nothing is sent until the user names one. 'none': it takes no name. */
  model: 'default' | 'needed' | 'none';
}

/**
 * What a command-line AI tool must describe to be built in.
 * A provider is pure data plus parsing. It never starts a process, so it can
 * be tested with plain strings. See docs/ADDING_A_PROVIDER.md.
 */
export interface Provider extends Ai {
  kind: 'built-in';
  /** Executable names to look for, without an extension. */
  binaries: string[];
  /** Folder inside a Mac app that brings the tool along. It is on no PATH. */
  macApp?: string;
  /** Found in what the real tool prints for `--version`, so another program is not taken for it. */
  identity: RegExp;
  /** Asked for `identity` instead of `--version`, for a tool that prints only a number there. Must be free and must not start a sign-in. */
  identityArgs?: string[];
  /** Locate only on startup. Check explicitly before running status or model commands. */
  manualCheck?: boolean;
  installUrl: string;
  /** Command the user runs in a terminal to sign in. Shown, never executed. */
  signInCommand: string;
  /** A quick, free command that reports whether the user is signed in. */
  auth: { args: string[]; read(result: ExecResult): AuthState };
  /** Models to offer in the picker: a fixed list, or a free command that lists them. */
  models?: readonly Model[] | { args: string[]; /** Written to its standard input. */ input?: string; read(result: ExecResult): Model[] };
  /**
   * Arguments for one run. The prompt is always sent on standard input, so it
   * is deliberately not available here. Never read note content in this method.
   */
  args(options: RunOptions): string[];
  /** Files the tool must find in the empty folder it starts in, by their path there. Never put question or note text in them. */
  files?: Readonly<Record<string, string>>;
  /** For a tool that takes the question in a format of its own. Without it the plain text is sent. */
  input?(prompt: string, folder: string): Input;
  /**
   * The memory the tool keeps by itself, apart from the page. Off unless the user turns it on.
   * `off` and `on` say what each means. Without `on` it cannot be used, and `off` says why.
   */
  memory: { off: string; on?: string };
  /** For a tool that runs online: how to find work there after its link was lost. */
  lookThere?: string;
  /** Called once per run. Turns each stdout line into events. */
  parser(): (line: string) => ProviderEvent[];
}

/** What goes to standard input, all of it by this one path. */
export interface Input {
  first: string;
  /**
   * For a tool that must be answered before it takes the question: what to write after this line of its output, if anything.
   * It may throw, which ends the run. Without it, standard input is closed after `first`. With it, when the run ends.
   */
  next?(line: string): string | undefined;
}

/** `group` is a heading in the list. `called` is what a chat calls it, if its ID says little to a reader. */
export interface Model { id: string; name: string; group?: string; called?: string; note?: string }
/** A menu label or its fallback ID can also end up in a saved chat. */
export const MAX_MODEL_LENGTH = 256;
/** It can become an argument, so it must never look like a flag. */
export const isModelName = (name: string) => /^\w[\w./:@-]*$/.test(name) && !looksLikeKey(name);

/** A guard against obvious pastes, not a way to tell all keys from ordinary text. */
export const KEY_SHAPE = /\b(?:sk|pplx|xai|gsk|gh[pousr]|github_pat|hf)[-_][\w-]{8,}|\bAIza[\w-]{12,}|\bya29\.[\w.-]+|\bEAA[\w-]{24,}/;
export function looksLikeKey(value: string): boolean {
  const key = (text: string) => KEY_SHAPE.test(text) || /\b(?:bearer\s+|(?:api[-_ ]?key|token|secret|password)(?:\s*[=:]\s*|\s+))\S{4,}/i.test(text);
  if (key(value)) return true;
  try { return value.includes('%') && key(decodeURIComponent(value)); } catch { return false; }
}
/** A model ID as a tool or server reported it, or nothing where it could not be one. */
export const reportedModel = (value: unknown) =>
  typeof value === 'string' && value.length <= MAX_MODEL_LENGTH && isModelName(value) ? value : undefined;
/**
 * What a chat calls the model of an answer. `asked` is what was sent. A plain word is an alias, and a date
 * after the same ID is the same model. Anything else that differs is said, so a swap is never silent.
 */
export function answeredBy(asked: string, used: string) {
  const same = !asked || /^[a-z]+$/.test(asked) || used === asked
    || (used.startsWith(asked) && /^[-:@](\d{8}|\d{4}-\d{2}-\d{2}|latest)$/.test(used.slice(asked.length)));
  return same ? used : `${used}; you chose ${asked}`;
}
export type AuthState = 'signed-in' | 'signed-out' | 'unknown';
/** `ended` is when the process is really gone, which can be a moment after it was stopped. */
export interface ExecResult { code: number | null; stdout: string; stderr: string; ended?: Promise<void> }
export interface RunOptions {
  model?: string;
  timeoutSeconds: number;
  /** Whether the user turned the tool's own memory on. */
  memory?: boolean;
  /** Set only when `structure` is 'schema' and the caller wants a structured reply. */
  schemaFile?: string;
}

export type FailureReason = 'signed-out' | 'needs-you' | 'failed';
export type ProviderEvent =
  | ({ type: 'session' } & Session)
  /** The whole answer so far, or with `part` the whole of one part of it. Parts are put together once, at the end. */
  | { type: 'answer'; text: string; part?: string }
  | { type: 'activity'; label: string }
  /** The exact model the tool says is answering. The last one counts. */
  | { type: 'model'; id: string }
  /** The provider confirmed that nothing is left running in the cloud, however it ended. */
  | { type: 'remote-ended' }
  | { type: 'end'; ok: true }
  | { type: 'end'; ok: false; reason: FailureReason; message: string };

/** `shortLived`: the provider deletes it after a day. */
export interface Session { id: string; url?: string; shortLived?: boolean }

/** The only ways a run can finish. 'answered' needs both text and the provider's own end signal. */
export type Outcome =
  | { status: 'answered'; text: string; session?: Session; /** The exact model that answered, if it was said. */ model?: string; /** Shown with the answer. */ doubt?: string }
  | {
      status: 'missing' | 'signed-out' | 'needs-you' | 'failed' | 'timed-out' | 'stopped';
      message: string;
      /** What may be sent changed before the start, so none of the text has left. Says nothing about the tool. */
      notSent?: true;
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
