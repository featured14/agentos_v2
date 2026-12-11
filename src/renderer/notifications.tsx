import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, ChevronRight, Monitor, TriangleAlert } from "lucide-react";
import type { InboxItem } from "../shared/notifications";
import { playNotificationSound } from "./notification-sound";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Switch } from "./components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";
import { EmptyState, Notice } from "./ui/feedback";
import { Modal } from "./ui/modal";
import { dateTimeText } from "./work/api";

export function useInbox(active: boolean) {
  const [data, setData] = useState<{ items: InboxItem[]; muted: boolean }>();
  const [failed, setFailed] = useState(false);
  const [activation, setActivation] = useState<{ id: number }>();
  const request = useRef(0);
  const reload = useCallback(async () => {
    const current = ++request.current;
    try {
      const next = await window.shell.inbox({ kind: "list" });
      if (request.current !== current) return;
      setData(next);
      setFailed(false);
    } catch {
      if (request.current === current) setFailed(true);
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    const unsubscribe = window.shell.onInboxEvent((event) => {
      if (event.kind === "activate") setActivation({ id: event.id });
      else {
        if (event.sound) void playNotificationSound();
        void reload();
      }
    });
    void reload();
    return () => {
      request.current++;
      unsubscribe();
    };
  }, [active, reload]);

  return { data, failed, reload, activation };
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
  const unread = items.filter((item) => !item.read);
  const visible = filter === "unread" ? unread : items;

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
          disabled={failed || unread.length === 0}
          onClick={() => {
            setSaveError(false);
            setSnapshot(
              unread.reduce((latest, { id }) => Math.max(latest, id), 0),
            );
          }}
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

export function NotificationSettings({
  inbox,
}: {
  inbox: ReturnType<typeof useInbox>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  async function mute(muted: boolean) {
    setSaving(true);
    setError(false);
    try {
      await window.shell.inbox({ kind: "mute", muted });
      await inbox.reload();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="flex flex-col items-start gap-4 rounded-lg border bg-card p-5">
      <h2 className="text-lg font-semibold">Notification sounds</h2>
      <label className="flex items-center gap-3 text-sm">
        <Switch
          checked={inbox.data?.muted ?? false}
          disabled={!inbox.data || inbox.failed || saving}
          onCheckedChange={(checked) => void mute(checked)}
        />
        Mute notification sounds
      </label>
      {(error || inbox.failed) && (
        <p role="alert" className="text-sm text-destructive">
          Sound settings are unavailable.
        </p>
      )}
      <Button variant="outline" onClick={() => void playNotificationSound()}>
        Preview Wood tap
      </Button>
    </section>
  );
}
