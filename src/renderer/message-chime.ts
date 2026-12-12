import { playNotificationSound, type PartialTone } from "./notification-sound";

const tones = [
  ["sine", 660, 0, 0.055, 0.025, 0.19, 0.2],
  ["sine", 880, 0.085, 0.055, 0.025, 0.19, 0.2],
] satisfies PartialTone[];

/** The message chime shares the sound player's reusable AudioContext. */
export const playMessageChime = () => playNotificationSound(tones);
