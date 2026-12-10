import { useEffect, useState } from "react";
import { imageExt, imageMime, type avatarState } from "../shared/draft";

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
        const image = imageExt.safeParse(file.ext);
        url = URL.createObjectURL(
          new Blob([file.bytes], {
            type: image.success
              ? imageMime[image.data]
              : file.ext === "webm"
                ? "video/webm"
                : "video/mp4",
          }),
        );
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
