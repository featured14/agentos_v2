let audio: AudioContext | undefined;

// Times are in seconds. Attack, decay and stop are relative to the partial start.
export type PartialTone = readonly [
  wave: OscillatorType,
  hz: number,
  offset: number,
  peak: number,
  attack: number,
  decay: number,
  stop: number,
  endHz?: number,
];

const woodTap = [
  ["triangle", 290, 0, 0.075, 0.008, 0.14, 0.15],
  ["sine", 515, 0, 0.019, 0.005, 0.055, 0.06],
] satisfies PartialTone[];

export async function playNotificationSound(
  tones: readonly PartialTone[] = woodTap,
) {
  try {
    audio ??= new AudioContext();
    await audio.resume();
    const start = audio.currentTime;
    for (const [wave, hz, offset, peak, attack, decay, stop, endHz] of tones) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      const at = start + offset;
      oscillator.type = wave;
      oscillator.frequency.setValueAtTime(hz, at);
      if (endHz !== undefined)
        oscillator.frequency.exponentialRampToValueAtTime(endHz, at + decay);
      gain.gain.setValueAtTime(0.001, at);
      gain.gain.linearRampToValueAtTime(peak, at + attack);
      gain.gain.exponentialRampToValueAtTime(0.001, at + decay);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(at);
      oscillator.stop(at + stop);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
    }
  } catch {
    // Sound is optional when the audio device is unavailable.
  }
}
