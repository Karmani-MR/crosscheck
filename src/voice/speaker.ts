/** Reads text aloud with the voices of this computer. Voices that work over the internet are never used. */
export class Speaker {
  /** What is being read. */
  now?: unknown;
  /** Who asked for the reading, set before the voices load, so that others can see it is taken. */
  asked?: unknown;
  private turn = 0;
  private look = 0;
  constructor(private changed: () => void) {}

  /** `about` says what the text is, and `visible` whether its Stop button can still be seen. False if there is no voice. */
  async read(about: unknown, lines: string[], visible: () => boolean): Promise<boolean> {
    this.stop();
    this.asked = about;
    const turn = this.turn, voices = await localVoices();
    if (turn !== this.turn) return true;
    if (!visible()) { this.asked = undefined; return true; }
    if (!voices.length) { this.asked = undefined; return false; }
    const language = navigator.language.split('-')[0]!;
    const voice = voices.find(v => v.default) ?? voices.find(v => v.lang.startsWith(language)) ?? voices[0]!;
    const all = lines.map(line => Object.assign(new SpeechSynthesisUtterance(line), { voice, lang: voice.lang }));
    const last = all.at(-1);
    if (!last) { this.asked = undefined; return true; }
    const done = () => { if (turn === this.turn) this.stop(); };
    last.addEventListener('end', done);
    for (const part of all) part.addEventListener('error', done);
    this.now = about;
    this.look = window.setInterval(() => { if (!visible()) this.stop(); }, 300);
    for (const part of all) speechSynthesis.speak(part);
    this.changed();
    return true;
  }

  stop() {
    this.turn++;
    this.asked = undefined;
    window.clearInterval(this.look);
    if (this.now === undefined) return;
    this.now = undefined;
    speechSynthesis.cancel();
    this.changed();
  }
}

/** The list can be empty until the system has been asked for the first time. */
async function localVoices() {
  const local = () => speechSynthesis.getVoices().filter(voice => voice.localService);
  for (let i = 0; i < 10 && !local().length; i++) await new Promise(resolve => { window.setTimeout(resolve, 100); });
  return local();
}
