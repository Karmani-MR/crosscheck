/** What went wrong, as finished sentences. `command` is something to paste into a terminal. */
export interface Problem { message: string; command?: string }

/** Turns a recording into words. Another engine only has to do these two things. */
export interface SpeechEngine {
  /** Asked before the microphone is opened, so nobody talks to a tool that is not there. */
  check(): Promise<Problem | undefined>;
  /** `file` is a WAV file, deleted by the caller afterwards. The text is empty when no words were found. */
  transcribe(file: string): Promise<{ text: string } | { problem: Problem }>;
}
