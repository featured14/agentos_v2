import { useId } from "react";
import {
  avatarExt,
  avatarMatches,
  avatarStates,
  maxAvatarBytes,
  type Draft,
} from "../shared/draft";
import { Avatar } from "./ui/feedback";
import { useAvatarAsset } from "./avatar-asset";
import { Button, Input } from "./ui/controls";

export type AvatarSlot = { id: string; url?: string };
export type AvatarSlots = Partial<
  Record<(typeof avatarStates)[number], AvatarSlot>
>;

export async function uploadAvatar(
  state: (typeof avatarStates)[number],
  file: File,
) {
  const image = state === "static";
  const suffix = file.name.split(".").at(-1)?.toLowerCase();
  const ext = avatarExt.safeParse(suffix === "jpeg" ? "jpg" : suffix);
  if (
    !ext.success ||
    !avatarMatches(state, ext.data) ||
    file.size > maxAvatarBytes ||
    !file.size
  )
    throw new Error(
      image
        ? "Choose a PNG, JPEG or WebP image up to 20 MB."
        : "Choose an MP4, WebM or MOV video up to 20 MB.",
    );
  const url = URL.createObjectURL(file);
  try {
    if (image) {
      const probe = new Image();
      probe.src = url;
      await probe.decode().catch(() => {
        throw new Error("This image cannot be decoded.");
      });
    } else
      await new Promise<void>((resolve, reject) => {
        const probe = document.createElement("video");
        const finish = (ok: boolean) => {
          clearTimeout(timer);
          probe.onloadeddata = probe.onerror = null;
          probe.removeAttribute("src");
          probe.load();
          if (ok) resolve();
          else reject(new Error("This video cannot be decoded."));
        };
        const timer = setTimeout(() => finish(false), 5000);
        probe.onloadeddata = () => finish(probe.videoWidth > 0);
        probe.onerror = () => finish(false);
        probe.muted = true;
        probe.src = url;
      });
    const id = await window.shell.avatarStage({
      state,
      ext: ext.data,
      bytes: await file.arrayBuffer(),
    });
    if (!id)
      throw new Error(
        "The avatar could not be staged. Check the file format and try again.",
      );
    return { id, url };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function Preview({
  agentId,
  state,
  slot,
  label,
}: {
  agentId?: string;
  state: keyof AvatarSlots;
  slot: AvatarSlot;
  label: string;
}) {
  const saved = useAvatarAsset(slot.url ? undefined : agentId, state);
  const src = slot.url ?? saved;
  if (!src) return null;
  return state === "static" ? (
    <img
      src={src}
      alt={label + " preview"}
      className="size-20 rounded-full object-cover"
    />
  ) : (
    <video
      src={src}
      muted
      controls
      preload="metadata"
      aria-label={label + " preview"}
      className="max-h-24 w-full"
    />
  );
}

export function AvatarStep({
  agentId,
  color,
  slots,
  busy,
  change,
}: {
  agentId?: string;
  color: Draft["color"];
  slots: AvatarSlots;
  busy: boolean;
  change(state: keyof AvatarSlots, file?: File): void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-3">
      <Avatar large color={color} />
      <div className="grid grid-cols-2 gap-3">
        {avatarStates.map((state) => {
          const image = state === "static";
          const label = image
            ? "Static image"
            : state[0]?.toUpperCase() + state.slice(1);
          const slot = slots[state];
          const control = id + state;
          return (
            <div
              className="flex min-w-0 flex-col items-start gap-2 border-t pt-2"
              key={state}
            >
              <label htmlFor={control} className="text-sm font-medium">
                {label}
              </label>
              <Input
                id={control}
                type="file"
                accept={image ? ".png,.jpg,.jpeg,.webp" : ".mp4,.webm,.mov"}
                disabled={busy}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) change(state, file);
                }}
              />
              {slot && (
                <>
                  <Preview
                    agentId={agentId}
                    state={state}
                    slot={slot}
                    label={label}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => change(state)}
                  >
                    Remove {label}
                  </Button>
                </>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Optional · PNG, JPEG or WebP images · MP4, WebM or MOV videos · up to 20
        MB each.
      </p>
    </div>
  );
}
