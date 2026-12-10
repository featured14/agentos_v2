import { useId } from "react";
import {
  avatarExt,
  avatarStates,
  maxAvatarBytes,
  type Draft,
} from "../shared/draft";
import { Avatar } from "./ui/feedback";
import { Button } from "./ui/controls";

export type AvatarSlot = { id: string; url: string; name: string };
export type AvatarSlots = Partial<
  Record<(typeof avatarStates)[number], AvatarSlot>
>;

export async function uploadAvatar(
  state: (typeof avatarStates)[number],
  file: File,
) {
  const ext = avatarExt.safeParse(file.name.split(".").at(-1)?.toLowerCase());
  if (!ext.success || file.size > maxAvatarBytes || !file.size)
    throw new Error("Choose an MP4, WebM or MOV video up to 20 MB.");
  const url = URL.createObjectURL(file);
  try {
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
        "The video could not be staged. Check the file format and try again.",
      );
    return { id, url, name: file.name };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export function AvatarStep({
  color,
  slots,
  busy,
  change,
}: {
  color: Draft["color"];
  slots: AvatarSlots;
  busy: boolean;
  change(state: (typeof avatarStates)[number], file?: File): void;
}) {
  const id = useId();
  return (
    <div className="stack">
      <div className="row">
        <Avatar large color={color} />
        <p className="small muted">
          If a clip is missing, AgentOS uses your agent colour.
        </p>
      </div>
      <div className="avatar-slots">
        {avatarStates.map((state) => {
          const name = state[0]?.toUpperCase() + state.slice(1);
          const slot = slots[state];
          const control = id + state;
          return (
            <section
              className="stack border-t border-border py-[0.4rem]"
              aria-label={name}
              key={state}
            >
              <strong>{name}</strong>
              {slot && (
                <>
                  <video
                    src={slot.url}
                    muted
                    controls
                    preload="metadata"
                    aria-label={`${name} preview`}
                  />
                  <p className="caption muted avatar-filename">{slot.name}</p>
                </>
              )}
              <label htmlFor={control} className="caption">
                {slot ? "Replace" : "Upload"} {name} video
              </label>
              <input
                id={control}
                type="file"
                accept=".mp4,.webm,.mov"
                disabled={busy}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) change(state, file);
                }}
              />
              {slot && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => change(state)}
                >
                  Remove clip
                </Button>
              )}
            </section>
          );
        })}
      </div>
      <p className="caption muted">
        Optional · MP4, WebM or MOV · up to 20 MB per state. Listening is
        reserved for voice input.
      </p>
    </div>
  );
}
