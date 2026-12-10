import type { AvatarAsset } from "../shared/shell";

/** Saved static avatars of active agents, shared by every place that shows
 *  one: each is read once over IPC and kept as one object URL until the agent
 *  is saved again (`reload`) or deleted (`forget`). */
export function createAvatarStore(
  read: (agentId: string) => Promise<AvatarAsset | null>,
  toUrl: (file: AvatarAsset) => Promise<string>,
  revoke: (url: string) => void,
) {
  // null: read, no image. Missing: not read yet.
  const urls = new Map<string, string | null>();
  // The token of each agent's latest read: only that read lands.
  const latest = new Map<string, number>();
  let reads = 0;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());

  function set(agentId: string, url: string | null) {
    const previous = urls.get(agentId);
    urls.set(agentId, url);
    notify();
    if (previous) revoke(previous);
  }

  function fetch(agentId: string) {
    const current = ++reads;
    latest.set(agentId, current);
    return read(agentId)
      .then((file) => file && toUrl(file))
      .then(
        (url) => {
          if (latest.get(agentId) === current) set(agentId, url);
          else if (url) revoke(url);
        },
        // A failed read or conversion keeps the image on screen, if any.
        () => {
          if (latest.get(agentId) === current && !urls.has(agentId))
            set(agentId, null);
        },
      );
  }

  return {
    get: (agentId: string) => urls.get(agentId),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Reads the avatar unless it is already read or being read. */
    load(agentId: string) {
      if (latest.has(agentId)) return;
      void fetch(agentId);
    },
    /** Reads it again; the old image stays on screen until the new one is in. */
    reload: (agentId: string) => fetch(agentId),
    /** Drops the agent's image. `quiet` (for a deleted agent) leaves the
     *  avatars still on screen as they are, so a leaving card keeps its image
     *  while it animates out. */
    forget(agentId: string, { quiet = false } = {}) {
      latest.delete(agentId);
      const previous = urls.get(agentId);
      if (urls.delete(agentId) && !quiet) notify();
      if (previous) revoke(previous);
    },
  };
}
