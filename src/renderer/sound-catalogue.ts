import type { SoundId } from "../shared/notifications";
import { playMessageChime } from "./message-chime";
import { playNotificationSound, type PartialTone } from "./notification-sound";

export const soundLabels = {
  "message-chime": "Message Chime",
  "wood-tap": "Wood Tap",
  "dawn-bell": "Dawn Bell",
  "sea-glass": "Sea Glass",
  "felt-marimba": "Felt Marimba",
  "soft-cascade": "Soft Cascade",
  "warm-bubble": "Warm Bubble",
  "thumb-piano": "Thumb Piano",
} satisfies Record<SoundId, string>;

const alternatives = {
  "dawn-bell": [
    ["sine", 392, 0, 0.051, 0.012, 0.18, 0.19],
    ["sine", 1008, 0, 0.012, 0.006, 0.08, 0.09],
    ["sine", 494, 0.115, 0.044, 0.014, 0.21, 0.22],
    ["sine", 1270, 0.115, 0.01, 0.007, 0.09, 0.1],
  ],
  "sea-glass": [
    ["sine", 1047, 0, 0.049, 0.016, 0.29, 0.3],
    ["sine", 1673, 0, 0.012, 0.008, 0.105, 0.115],
    ["sine", 2342, 0, 0.006, 0.006, 0.055, 0.065],
  ],
  "felt-marimba": [
    ["sine", 349, 0, 0.064, 0.01, 0.245, 0.255],
    ["sine", 1396, 0, 0.022, 0.004, 0.065, 0.075],
    ["sine", 3385, 0, 0.007, 0.004, 0.03, 0.04],
  ],
  "soft-cascade": [
    ["triangle", 523, 0, 0.048, 0.014, 0.15, 0.16],
    ["triangle", 440, 0.094, 0.046, 0.016, 0.15, 0.16],
    ["triangle", 349, 0.188, 0.054, 0.02, 0.2, 0.21],
  ],
  "warm-bubble": [
    ["sine", 310, 0, 0.061, 0.031, 0.255, 0.265, 233],
    ["sine", 620, 0, 0.018, 0.027, 0.14, 0.15, 466],
  ],
  "thumb-piano": [
    ["sine", 587, 0, 0.053, 0.009, 0.295, 0.305],
    ["sine", 1615, 0, 0.018, 0.005, 0.125, 0.135],
    ["sine", 3111, 0, 0.007, 0.004, 0.055, 0.065],
  ],
} satisfies Record<
  Exclude<SoundId, "message-chime" | "wood-tap">,
  PartialTone[]
>;

export function playSound(sound: SoundId) {
  if (sound === "message-chime") return playMessageChime();
  return playNotificationSound(
    sound === "wood-tap" ? undefined : alternatives[sound],
  );
}
