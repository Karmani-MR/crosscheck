/** A recorder that does not say it ended is not waited for any longer. */
const END_MS = 3000;
/** What speech recognition works with. */
export const RATE = 16000;

export interface Sound { samples: Float32Array; peak: number }
export interface Recording {
  /** How loud it is right now, from 0 to 1. */
  level(): number;
  /** Turns the microphone off and gives the sound. */
  finish(): Promise<Sound>;
  /** Turns the microphone off and forgets the sound. */
  drop(): void;
}

/** Thrown when the recording was no longer wanted by the time the microphone was allowed. Nothing was recorded. */
export class NotWanted extends Error {}

/** Turns the microphone on. The sound stays in memory. `ended` is called if the microphone goes away or the recording ends by itself. `wanted` is asked as soon as permission returns, before any recorder starts. */
export async function record(ended: () => void, wanted: () => boolean = () => true): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  // The microphone is on from here. Whatever goes wrong next, it is turned off at once, without waiting for anything.
  let context: AudioContext | undefined;
  const off = () => { stream.getTracks().forEach(track => track.stop()); void context?.close(); context = undefined; };
  // Switched off, ended or another chat while the permission question was open: no recorder ever starts.
  if (!wanted()) { off(); throw new NotWanted(); }
  try { return listen(stream, context = new AudioContext(), off, ended); } catch (error) { off(); throw error; }
}

function listen(stream: MediaStream, context: AudioContext, off: () => void, ended: () => void): Recording {
  const meter = context.createAnalyser(), recorder = new MediaRecorder(stream);
  const pieces: Blob[] = [], wave = new Float32Array(meter.fftSize);
  context.createMediaStreamSource(stream).connect(meter);
  recorder.addEventListener('dataavailable', event => { pieces.push(event.data); });
  const stopped = new Promise(resolve => { recorder.addEventListener('stop', resolve); });
  recorder.addEventListener('stop', ended);
  recorder.addEventListener('error', ended);
  stream.getAudioTracks()[0]?.addEventListener('ended', ended);
  recorder.start();
  return {
    level() { meter.getFloatTimeDomainData(wave); return loudest(wave); },
    async finish() {
      // Its sound is complete once stop() returns, and arrives a moment later.
      try { if (recorder.state !== 'inactive') recorder.stop(); } finally { off(); }
      await Promise.race([stopped, new Promise((_, reject) => { window.setTimeout(() => reject(new Error('The recorder did not end.')), END_MS); })]);
      const bytes = await new Blob(pieces).arrayBuffer();
      // A recording without any sound in it, such as after a very short press, can't be decoded.
      const samples = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes).then(sound => sound.getChannelData(0), () => new Float32Array());
      return { samples, peak: loudest(samples) };
    },
    // A recorder without a microphone ends by itself.
    drop: off,
  };
}

function loudest(samples: Float32Array) {
  let most = 0;
  for (const sample of samples) most = Math.max(most, Math.abs(sample));
  return Math.min(most, 1);
}

/** One channel, 16 bits. */
export function wav(samples: Float32Array): Uint8Array {
  const size = samples.length * 2, bytes = new Uint8Array(44 + size), view = new DataView(bytes.buffer);
  const word = (at: number, text: string) => { for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i); };
  word(0, 'RIFF'); view.setUint32(4, 36 + size, true); word(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  word(36, 'data'); view.setUint32(40, size, true);
  samples.forEach((sample, i) => view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true));
  return bytes;
}
