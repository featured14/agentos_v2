import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, ChevronRight, Monitor, TriangleAlert } from "lucide-react";
import type { InboxItem, InboxPage } from "../shared/notifications";
import { playSound } from "./sound-catalogue";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";
import { EmptyState, Notice } from "./ui/feedback";
import { Modal } from "./ui/modal";
import { dateTimeText } from "./work/api";

export function useInbox(active: boolean) {
  const [data, setData] = useState<InboxPage>();
  const [failed, setFailed] = useState(false);
  const [unread, setUnreadCount] = useState(0);
  const [available, setAvailable] = useState(true);
  const [recovered, setRecovered] = useState(false);
  const unavailableSeen = useRef(false);
  const dismissRecovered = useCallback(() => setRecovered(false), []);
  useEffect(() => {
    if (!recovered) return;
    const timer = setTimeout(dismissRecovered, 5000);
    return () => clearTimeout(timer);
  }, [recovered, dismissRecovered]);
  // Keep the boundary of the pages the user requested, even if a row is deleted.
  const oldest = useRef<Pick<InboxItem, "at" | "id"> | undefined>(undefined);
  const refreshing = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const request = useRef(0);
  const paging = useRef(false);
  const filter = useRef(false);
  const reload = useCallback(async () => {
    const current = ++request.current;
    refreshing.current = true;
    try {
      const oldestLoaded = oldest.current;
      const unread = filter.current;
      let next = await window.shell.inbox({ kind: "list", unread });
      if (request.current !== current) return;
      const items = [...next.items];
      let before = next.before;
      if (oldestLoaded) {
        const inRange = ({ at, id }: Pick<InboxItem, "at" | "id">) =>
          at > oldestLoaded.at ||
          (at === oldestLoaded.at && id >= oldestLoaded.id);
        while (
          before &&
          inRange(before) &&
          (before.at !== oldestLoaded.at || before.id !== oldestLoaded.id)
        ) {
          next = await window.shell.inbox({ kind: "list", unread, before });
          if (request.current !== current) return;
          const loaded = next.items.filter(inRange);
          items.push(...loaded);
          const last = items.at(-1)!;
          before =
            loaded.length === next.items.length
              ? next.before
              : { at: last.at, id: last.id };
          if (loaded.length !== next.items.length) break;
        }
      }
      setData({ ...next, before, items });
      setUnreadCount(next.unread);
      setAvailable(true);
      if (unavailableSeen.current) {
        unavailableSeen.current = false;
        setRecovered(true);
      }
      setFailed(false);
    } catch {
      if (request.current === current) setFailed(true);
    } finally {
      if (request.current === current) refreshing.current = false;
    }
  }, []);
  const setUnread = useCallback(
    (unread: boolean) => {
      if (filter.current === unread) return;
      filter.current = unread;
      oldest.current = undefined;
      setData(undefined);
      void reload();
    },
    [reload],
  );
  const more = useCallback(async () => {
    if (!data?.before || paging.current || refreshing.current) return;
    paging.current = true;
    setLoadingMore(true);
    const current = request.current;
    try {
      const next = await window.shell.inbox({
        kind: "list",
        before: data.before,
        unread: filter.current,
      });
      if (current !== request.current) return;
      oldest.current = next.items.at(-1) ?? oldest.current;
      setData(
        (old) => old && { ...next, items: [...old.items, ...next.items] },
      );
      setUnreadCount(next.unread);
    } catch {
      if (current === request.current) setFailed(true);
    } finally {
      paging.current = false;
      setLoadingMore(false);
    }
  }, [data]);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = window.shell.onInboxEvent((event) => {
      if (event.sound) void playSound(event.sound);
      if (event.available !== undefined) {
        setAvailable(event.available);
        if (!event.available) {
          dismissRecovered();
          unavailableSeen.current = true;
          clearTimeout(timer);
          setFailed(true);
          request.current++;
          return;
        }
      }
      clearTimeout(timer);
      timer = setTimeout(() => void reload(), 50);
    });
    void reload();
    return () => {
      request.current++;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [active, reload, dismissRecovered]);
  return {
    data,
    unread,
    failed,
    reload,
    more,
    loadingMore,
    setUnread,
    available,
    recovered,
    dismissRecovered,
  };
}

export function StorageHealthNotice({
  inbox,
}: {
  inbox: ReturnType<typeof useInbox>;
}) {
  const [failed, setFailed] = useState(false);
  if (inbox.available && !inbox.recovered) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-3 border-b px-6 py-2 text-sm"
    >
      {inbox.available
        ? "Storage recovered. Saved data is available again."
        : "Storage unavailable. Saved data cannot be read or changed."}
      {inbox.available ? (
        <Button size="sm" variant="outline" onClick={inbox.dismissRecovered}>
          Dismiss
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setFailed(false);
            void window.shell.retry().catch(() => setFailed(true));
          }}
        >
          Retry storage
        </Button>
      )}
      {failed && !inbox.available && (
        <span role="alert">Storage retry could not start.</span>
      )}
    </div>
  );
}

export function MemoryHealthNotice() {
  const [degraded, setDegraded] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let useInitial = true;
    const unsubscribe = window.shell.onMemoryHealth((next) => {
      useInitial = false;
      setDegraded(next);
    });
    void window.shell
      .memoryDegraded()
      .then((next) => {
        if (useInitial) setDegraded(next);
      })
      .catch(() => undefined);
    return () => {
      useInitial = false;
      unsubscribe();
    };
  }, []);
  if (!degraded) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-3 border-b px-6 py-2 text-sm"
    >
      Memory is degraded. Some memory operations may be unavailable.
      <Button
        size="sm"
        variant="outline"
        disabled={retrying}
        onClick={() => {
          setRetrying(true);
          setFailed(false);
          void window.shell
            .retryMemory()
            .catch(() => setFailed(true))
            .finally(() => setRetrying(false));
        }}
      >
        Retry memory
      </Button>
      {failed && <span role="alert">Memory retry failed.</span>}
    </div>
  );
}

const labels = {
  reminder: "Reminder",
  update: "System update",
  delivery: "Delivery blocked",
};

export function NotificationsPage({
  inbox,
  filter,
  setFilter,
  selected,
  open,
  error,
}: {
  inbox: ReturnType<typeof useInbox>;
  filter: string;
  setFilter(filter: string): void;
  selected?: number;
  open(id: number): void;
  error?: string;
}) {
  const [snapshot, setSnapshot] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { data, failed, reload } = inbox;
  const items = data?.items ?? [];
  const visible = items;
  useEffect(() => {
    inbox.setUnread(filter === "unread");
  }, [filter, inbox.setUnread]);

  useEffect(() => {
    if (selected === undefined || !data) return;
    const rows = new Map(
      Array.from(
        list.current?.querySelectorAll<HTMLButtonElement>(
          "[data-notification-id]",
        ) ?? [],
      ).map((row) => [Number(row.dataset.notificationId), row]),
    );
    const index = data.items.findIndex(({ id }) => id === selected);
    const next = data.items.slice(index + 1).find(({ id }) => rows.has(id));
    const previous = data.items
      .slice(0, Math.max(0, index))
      .reverse()
      .find(({ id }) => rows.has(id));
    const target =
      rows.get(selected) ??
      rows.get(next?.id ?? previous?.id ?? 0) ??
      heading.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
    // Restore only on entry or when a source opens unsuccessfully.
  }, [selected, Boolean(data)]);

  async function confirmAll() {
    setSaving(true);
    setSaveError(false);
    try {
      const current = await window.shell.inbox({ kind: "list" });
      if (current.through) setSnapshot(current.through);
      else await reload();
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  }

  async function markAll() {
    if (snapshot === undefined || saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      await window.shell.inbox({ kind: "readThrough", through: snapshot });
      await reload();
      setSnapshot(undefined);
      setAnnouncement("Notifications marked as read.");
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className="flex min-h-0 flex-1 flex-col"
      aria-label="Notifications inbox"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-6 py-4">
        <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold">
          Notifications
        </h1>
        <Button
          variant="outline"
          disabled={failed || saving || !data?.unread}
          onClick={() => void confirmAll()}
        >
          Mark all as read
        </Button>
      </header>
      <Tabs
        value={filter}
        onValueChange={setFilter}
        className="min-h-0 flex-1 px-6 pt-4"
      >
        <TabsList aria-label="Filter notifications">
          <TabsTrigger value="all">All</TabsTrigger>
          <TabsTrigger value="unread">Unread</TabsTrigger>
        </TabsList>
        <TabsContent value={filter} className="min-h-0 overflow-auto pb-5">
          <p role="status" className="sr-only">
            {announcement}
          </p>
          {saveError && snapshot === undefined && (
            <Notice icon={<TriangleAlert />} alert tone="warning">
              Couldn’t load the notification snapshot. Try again.
            </Notice>
          )}
          {error && (
            <Notice icon={<TriangleAlert />} alert tone="warning">
              {error}
            </Notice>
          )}
          {failed ? (
            <Notice icon={<TriangleAlert />} alert tone="warning">
              <p>Notifications couldn’t be loaded.</p>
              <Button variant="outline" onClick={() => void reload()}>
                Retry
              </Button>
            </Notice>
          ) : !data ? (
            <p role="status" className="py-4 text-sm text-muted-foreground">
              Loading notifications…
            </p>
          ) : !visible.length ? (
            <EmptyState
              icon={<Bell />}
              title={
                filter === "unread"
                  ? "You’re all caught up"
                  : "No notifications yet"
              }
            >
              {filter === "unread"
                ? "New reminders and system notices will appear here."
                : "Scheduler reminders and system notices will appear here."}
            </EmptyState>
          ) : (
            <div
              ref={list}
              role="list"
              aria-label="Notification history"
              className="mt-2 overflow-hidden rounded-lg border bg-card"
            >
              {visible.map((item) => (
                <div
                  key={item.id}
                  role="listitem"
                  className="border-b last:border-b-0"
                >
                  <Button
                    data-notification-id={item.id}
                    variant="ghost"
                    onClick={() => open(item.id)}
                    className="relative h-auto w-full items-start justify-start gap-3 rounded-none px-4 py-3 text-left whitespace-normal focus-visible:z-10 focus-visible:ring-inset"
                  >
                    <span className="grid size-8 shrink-0 place-items-center rounded-md border bg-background text-primary">
                      {item.source.kind === "reminder" ? (
                        <Bell aria-hidden="true" />
                      ) : (
                        <Monitor aria-hidden="true" />
                      )}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
                      <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>{labels[item.source.kind]}</span>
                        {!item.read && (
                          <Badge variant="secondary">Unread</Badge>
                        )}
                        {item.late && (
                          <Badge variant="outline">Delivered late</Badge>
                        )}
                      </span>
                      <span className="font-semibold [overflow-wrap:anywhere]">
                        {item.title}
                      </span>
                      <span className="line-clamp-2 text-sm font-normal text-muted-foreground [overflow-wrap:anywhere]">
                        {item.preview}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                      <time dateTime={new Date(item.at).toISOString()}>
                        {dateTimeText.format(item.at)}
                      </time>
                      <ChevronRight aria-hidden="true" />
                    </span>
                  </Button>
                </div>
              ))}
            </div>
          )}
          {data?.before && !failed && (
            <Button
              variant="outline"
              disabled={inbox.loadingMore}
              onClick={() => void inbox.more()}
            >
              {inbox.loadingMore ? "Loading…" : "Load older notifications"}
            </Button>
          )}
        </TabsContent>
      </Tabs>
      {snapshot !== undefined && (
        <Modal
          title="Mark all notifications as read?"
          description="Notifications that arrive while this dialog is open will stay unread."
          close={() => {
            if (!saving) setSnapshot(undefined);
          }}
        >
          {saveError && (
            <p role="alert" className="text-sm text-destructive">
              Couldn’t mark notifications as read. Try again.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              data-autofocus
              variant="outline"
              disabled={saving}
              onClick={() => setSnapshot(undefined)}
            >
              Cancel
            </Button>
            <Button disabled={saving} onClick={() => void markAll()}>
              Mark all as read
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
