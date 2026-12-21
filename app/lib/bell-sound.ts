"use client";

let audio: AudioContext | null = null;

/** A small struck bell: a few inharmonic partials that die away at different speeds. */
export function strike(volume = 0.16) {
  audio ??= new AudioContext();
  if (audio.state === "suspended") void audio.resume();
  const at = audio.currentTime;
  const out = audio.createGain();
  out.gain.value = volume;
  out.connect(audio.destination);
  for (const [ratio, level, seconds] of [
    [1, 1, 1.6],
    [2.0, 0.55, 1.1],
    [2.76, 0.4, 0.7],
    [5.4, 0.2, 0.3],
  ]) {
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.value = 660 * ratio;
    gain.gain.setValueAtTime(level, at);
    gain.gain.exponentialRampToValueAtTime(0.0008, at + seconds);
    tone.connect(gain).connect(out);
    tone.start(at);
    tone.stop(at + seconds);
  }
}
