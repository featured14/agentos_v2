import { useEffect, useState, useSyncExternalStore } from "react";
import { imageExt, imageMime, type avatarState } from "../shared/draft";
import { createAvatarStore } from "./avatar-store";
import type { AvatarAsset, ChatAgent } from "../shared/shell";

function assetUrl(file: AvatarAsset) {
  const image = imageExt.safeParse(file.ext);
  return URL.createObjectURL(
    new Blob([file.bytes], {
      type: image.success
        ? imageMime[image.data]
        : file.ext === "webm"
          ? "video/webm"
          : "video/mp4",
    }),
  );
}

export function useAvatarAsset(
  agentId: string | undefined,
  state: (typeof avatarState.options)[number],
) {
  const [asset, setAsset] = useState<{ agentId: string; url: string }>();
  useEffect(() => {
    if (!agentId) return;
    let live = true;
    let url: string | undefined;
    void window.shell
      .avatarRead(agentId, state)
      .then((file) => {
        if (!live || !file) return;
        url = assetUrl(file);
        setAsset({ agentId, url });
      })
      .catch(() => undefined);
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [agentId, state]);
  return asset?.agentId === agentId ? asset?.url : undefined;
}

// Decoded before it replaces an image on screen, so the avatar never shows
// its fallback in between. An image that can't be decoded is refused.
async function decodedUrl(file: AvatarAsset) {
  const url = assetUrl(file);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
  return url;
}

export const agentAvatars = createAvatarStore(
  (agentId) => window.shell.avatarRead(agentId, "static"),
  decodedUrl,
  (url) => URL.revokeObjectURL(url),
);

/** The object URL of the agent's saved static avatar, once it has loaded. */
export function useAgentAvatar(agent?: Pick<ChatAgent, "id" | "staticAvatar">) {
  const agentId = agent?.staticAvatar ? agent.id : undefined;
  const snapshot = () => (agentId ? agentAvatars.get(agentId) : undefined);
  const url = useSyncExternalStore(agentAvatars.subscribe, snapshot, snapshot);
  useEffect(() => {
    if (agentId) agentAvatars.load(agentId);
  }, [agentId]);
  return url ?? undefined;
}
