import { useId, useRef, useState, type DragEvent } from "react";
import { Film, ImageUp, Pause, Play, X } from "lucide-react";
import {
  avatarExt,
  avatarMatches,
  avatarStates,
  maxAvatarBytes,
  type Draft,
} from "../shared/draft";
import { AgentAvatar } from "./ui/feedback";
import { useAvatarAsset } from "./avatar-asset";
import { IconButton } from "./ui/controls";
import { cn } from "./lib/utils";

/** `url` and `name` are set for files chosen in this session, not saved ones. */
export type AvatarSlot = { id: string; url?: string; name?: string };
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
    return { id, url, name: file.name };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

type State = keyof AvatarSlots;

function label(state: State) {
  return state === "static"
    ? "Static image"
    : state[0]?.toUpperCase() + state.slice(1);
}

function UploadSlot({
  agentId,
  state,
  slot,
  busy,
  change,
}: {
  agentId?: string;
  state: State;
  slot?: AvatarSlot;
  busy: boolean;
  change(state: State, file?: File): void;
}) {
  const id = useId();
  const [over, setOver] = useState(false);
  // Tied to the clip URL so a replaced clip never inherits "playing".
  const [playingSrc, setPlayingSrc] = useState<string>();
  const clip = useRef<HTMLVideoElement>(null);
  const image = state === "static";
  const name = label(state);
  const saved = useAvatarAsset(slot && !slot.url ? agentId : undefined, state);
  const src = slot?.url ?? saved;
  const playing = !!src && playingSrc === src;
  const Icon = image ? ImageUp : Film;
  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    const file = event.dataTransfer.files[0];
    if (file && !busy) change(state, file);
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span id={`${id}-label`} className="text-sm leading-none font-medium">
        {name}
      </span>
      {slot ? (
        <div className="flex h-14 min-w-0 items-center gap-3 rounded-lg border bg-muted/30 pr-1.5 pl-2">
          {src && image ? (
            <img
              src={src}
              alt=""
              className="size-10 shrink-0 rounded-md object-cover"
            />
          ) : src ? (
            <video
              src={src}
              muted
              preload="metadata"
              ref={clip}
              aria-label={name + " preview"}
              className="size-10 shrink-0 rounded-md bg-muted object-cover"
              loop
              onPlay={() => setPlayingSrc(src)}
              onPause={() => setPlayingSrc(undefined)}
            />
          ) : (
            <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
              <Icon className="size-4" />
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-sm" title={slot.name}>
            {slot.name ?? (image ? "Saved image" : "Saved clip")}
          </span>
          {src && !image && (
            <IconButton
              aria-label={`${playing ? "Pause" : "Play"} ${name} clip`}
              icon={playing ? <Pause /> : <Play />}
              onClick={() => {
                const video = clip.current;
                if (!video) return;
                if (video.paused) void video.play().catch(() => undefined);
                else video.pause();
              }}
            />
          )}
          <IconButton
            aria-label={`Remove ${name}`}
            icon={<X />}
            disabled={busy}
            onClick={() => change(state)}
          />
        </div>
      ) : (
        <label
          htmlFor={id}
          data-over={over || undefined}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={drop}
          className={cn(
            "flex h-14 cursor-pointer items-center gap-3 rounded-lg border border-dashed px-3 text-sm text-muted-foreground transition-colors hover:border-ring/60 hover:bg-accent/40 hover:text-foreground has-[input:focus-visible]:border-ring has-[input:focus-visible]:ring-[3px] has-[input:focus-visible]:ring-ring/50 data-over:border-ring data-over:bg-accent/40",
            busy && "pointer-events-none opacity-50",
          )}
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted">
            <Icon className="size-4" />
          </span>
          <span className="min-w-0 flex-1 truncate">
            {image ? "Upload an image" : "Upload a clip"}
          </span>
          <input
            id={id}
            type="file"
            className="sr-only"
            aria-labelledby={`${id}-label`}
            accept={image ? ".png,.jpg,.jpeg,.webp" : ".mp4,.webm,.mov"}
            disabled={busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) change(state, file);
            }}
          />
        </label>
      )}
    </div>
  );
}

export function AvatarStep({
  agentId,
  name,
  color,
  slots,
  busy,
  change,
}: {
  agentId?: string;
  name: string;
  color: Draft["color"];
  slots: AvatarSlots;
  busy: boolean;
  change(state: State, file?: File): void;
}) {
  const still = slots.static;
  const saved = useAvatarAsset(
    still && !still.url ? agentId : undefined,
    "static",
  );
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-6">
        <AgentAvatar
          name={name}
          color={color}
          src={still && (still.url ?? saved)}
          alt="Static image preview"
          className="size-28 text-4xl"
        />
        <p className="max-w-xs text-sm text-muted-foreground">
          Images: PNG, JPEG or WebP. Clips: MP4, WebM or MOV. Up to 20 MB each.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-5">
        {avatarStates.map((state) => (
          <UploadSlot
            key={state}
            agentId={agentId}
            state={state}
            slot={slots[state]}
            busy={busy}
            change={change}
          />
        ))}
      </div>
    </div>
  );
}
