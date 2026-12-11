let audio: AudioContext | undefined;

export async function playNotificationSound() {
  try {
    audio ??= new AudioContext();
    await audio.resume();
    const at = audio.currentTime;
    const notes = [
      {
        hz: 290,
        peak: 0.075,
        attack: 0.008,
        decay: 0.14,
        end: 0.15,
        wave: "triangle",
      },
      {
        hz: 515,
        peak: 0.019,
        attack: 0.005,
        decay: 0.055,
        end: 0.06,
        wave: "sine",
      },
    ] as const;
    for (const note of notes) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = note.wave;
      oscillator.frequency.setValueAtTime(note.hz, at);
      gain.gain.setValueAtTime(0.001, at);
      gain.gain.linearRampToValueAtTime(note.peak, at + note.attack);
      gain.gain.exponentialRampToValueAtTime(0.001, at + note.decay);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(at);
      oscillator.stop(at + note.end);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
    }
  } catch {
    // Sound is optional when the audio device is unavailable.
  }
}
