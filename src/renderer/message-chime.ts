/** The soft chime from the first notifications design prototype. */
export async function playMessageChime() {
  if (!window.AudioContext) return;
  let audio: AudioContext | undefined;
  try {
    const context = new AudioContext();
    audio = context;
    await context.resume();
    const start = context.currentTime;
    [660, 880].forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + index * 0.085;
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.001, at);
      gain.gain.linearRampToValueAtTime(0.055, at + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.19);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.2);
      if (index === 1)
        oscillator.onended = () => void context.close().catch(() => undefined);
    });
  } catch {
    await audio?.close().catch(() => undefined);
  }
}
