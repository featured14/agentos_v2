import { useEffect, useState, type FormEvent } from "react";
import {
  Archive,
  ArrowRight,
  Clock,
  ListTodo,
  MessagesSquare,
  TriangleAlert,
} from "lucide-react";
import type { ChatAgent } from "../../shared/shell";
import {
  isTerminal,
  priorityLabels,
  statusLabels,
  taskPriorities,
  taskStatuses,
  type Project,
  type TaskComment,
  type TaskDetail,
  type TaskStatusChange,
  type TaskLinks,
  type TaskPriority,
} from "../../shared/tasks";
import { Button, Field, Input, Textarea } from "../ui/controls";
import { Notice } from "../ui/feedback";
import { Modal } from "../ui/modal";
import { authorName, dateText, dateTimeText, errorText, work } from "./api";
import { Choice, StatusBadge, StatusChoice } from "./parts";

const priorityOptions = taskPriorities.map((value) => ({
  value,
  label: priorityLabels[value],
}));

type LinkForm = { branch: string; pr: string; artifacts: string; jira: string };
const linkForm = (links: TaskLinks): LinkForm => ({
  branch: links.branch ?? "",
  pr: links.pr ?? "",
  artifacts: (links.artifacts ?? []).join("\n"),
  jira: links.jira ?? "",
});
const linksOf = (form: LinkForm): TaskLinks => ({
  branch: form.branch.trim(),
  pr: form.pr.trim(),
  artifacts: form.artifacts
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 20),
  jira: form.jira.trim(),
});

function LinkFields({
  form,
  change,
  disabled,
}: {
  form: LinkForm;
  change(next: LinkForm): void;
  disabled?: boolean;
}) {
  const field = (key: keyof LinkForm, label: string, help?: string) => (
    <Field label={label} help={help}>
      {(id, describedBy) =>
        key === "artifacts" ? (
          <Textarea
            id={id}
            aria-describedby={describedBy}
            rows={2}
            maxLength={10_000}
            disabled={disabled}
            value={form[key]}
            onChange={(event) =>
              change({ ...form, [key]: event.currentTarget.value })
            }
          />
        ) : (
          <Input
            id={id}
            aria-describedby={describedBy}
            className={key === "branch" ? "font-mono" : undefined}
            maxLength={500}
            disabled={disabled}
            value={form[key]}
            onChange={(event) =>
              change({ ...form, [key]: event.currentTarget.value })
            }
          />
        )
      }
    </Field>
  );
  return (
    <div className="grid grid-cols-2 gap-3 max-[560px]:grid-cols-1">
      {field("branch", "Branch")}
      {field("pr", "Pull request")}
      {field("artifacts", "Artifacts", "One path or link per line.")}
      {field("jira", "Jira link (optional)")}
    </div>
  );
}

/** Asks for the required reason before a task moves to Won't Do. */
function WontDoForm({
  agentId,
  task,
  cancel,
  done,
}: {
  agentId: string;
  task: { id: string; title: string };
  cancel(): void;
  done(next: TaskDetail): void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) {
      setError("Give a short reason.");
      return;
    }
    setBusy(true);
    try {
      done(
        await work({
          kind: "taskUpdate",
          agentId,
          taskId: task.id,
          patch: { status: "wont_do", reason: reason.trim() },
        }),
      );
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  }
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
      <p className="text-sm text-muted-foreground">
        Leave a short reason so the decision can surface if this comes up again.
        It is saved as a task comment, and the task archives after 24 hours.
      </p>
      <Field label="Reason (required)">
        {(id) => (
          <Textarea
            id={id}
            data-autofocus
            rows={3}
            maxLength={1000}
            required
            placeholder="Why are we skipping this?"
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
          />
        )}
      </Field>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={cancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          Move to Won’t Do
        </Button>
      </div>
    </form>
  );
}

/** The Won't Do reason form as its own dialog (a drop on Won't Do). */
export function WontDoDialog({
  agentId,
  task,
  cancel,
  done,
}: {
  agentId: string;
  task: { id: string; title: string };
  cancel(): void;
  done(next: TaskDetail): void;
}) {
  return (
    <Modal
      title="Move to Won’t Do?"
      kicker={
        // The kicker style is for system labels; a task title stays as typed.
        <span className="text-xs font-normal tracking-normal normal-case">
          {task.title}
        </span>
      }
      close={cancel}
    >
      <WontDoForm agentId={agentId} task={task} cancel={cancel} done={done} />
    </Modal>
  );
}

type Activity =
  | { kind: "comment"; at: number; entry: TaskComment }
  | { kind: "status"; at: number; entry: TaskStatusChange };

/** Comments and status changes, oldest first. A Won't Do reason saved with
 *  a recorded status change shows once, on the change. */
function activity(task: TaskDetail): Activity[] {
  const comments = task.thread.filter(
    (entry) =>
      entry.kind !== "wont_do_reason" ||
      !task.history.some(
        (change) =>
          change.createdAt === entry.createdAt && change.reason === entry.body,
      ),
  );
  return [
    ...comments.map((entry) => ({
      kind: "comment" as const,
      at: entry.createdAt,
      entry,
    })),
    ...task.history.map((entry) => ({
      kind: "status" as const,
      at: entry.createdAt,
      entry,
    })),
  ].sort((a, b) => a.at - b.at);
}

export function TaskDialog({
  agent,
  taskId,
  projects,
  close,
  changed,
  openChat,
}: {
  agent: ChatAgent;
  taskId: string;
  projects: Project[];
  close(): void;
  changed(): void;
  openChat(chatId: string): void;
}) {
  const [task, setTask] = useState<TaskDetail | null>();
  const [error, setError] = useState<string>();
  const [rejecting, setRejecting] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [links, setLinks] = useState<LinkForm>(linkForm({}));
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  function show(next: TaskDetail | null) {
    setTask(next);
    if (!next) return;
    setTitle(next.title);
    setDescription(next.description);
    setPriority(next.priority);
    setLinks(linkForm(next.links));
  }
  useEffect(() => {
    let live = true;
    work({ kind: "task", agentId: agent.id, taskId }).then(
      (next) => {
        if (live) show(next);
      },
      (failure: unknown) => {
        if (live) {
          setError(errorText(failure));
          setTask(null);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [agent.id, taskId]);
  /** Runs a change. A status change keeps unsaved edits in the form
   *  (`keepDraft`); a save or comment shows the saved task. */
  async function act(run: () => Promise<TaskDetail>, keepDraft = false) {
    setBusy(true);
    setError(undefined);
    try {
      const next = await run();
      if (keepDraft) setTask(next);
      else show(next);
      changed();
      return true;
    } catch (failure) {
      setError(errorText(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const project = projects.find((item) => item.id === task?.projectId);
  const readOnly =
    !!task && (task.archivedAt !== null || task.projectArchivedAt !== null);
  const dirty =
    !!task &&
    (title.trim() !== task.title ||
      description.trim() !== task.description ||
      priority !== task.priority ||
      JSON.stringify(linkForm(linksOf(links))) !==
        JSON.stringify(linkForm(task.links)));
  const kicker = readOnly ? (
    <>
      <Archive aria-hidden="true" /> Archived task
    </>
  ) : (
    <>
      <ListTodo aria-hidden="true" /> Task details
    </>
  );
  if (task && rejecting)
    return (
      <WontDoDialog
        agentId={agent.id}
        task={task}
        cancel={() => setRejecting(false)}
        done={(next) => {
          // Keeps unsaved edits, as other status changes do.
          setTask(next);
          changed();
          setRejecting(false);
        }}
      />
    );
  return (
    <Modal
      wide
      title={
        task ? (
          <>
            <span className="tabular-nums">#{task.number}</span> {task.title}
          </>
        ) : (
          "Task"
        )
      }
      kicker={kicker}
      close={close}
    >
      {task === undefined ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading task…
        </p>
      ) : task === null ? (
        <Notice icon={<TriangleAlert />} tone="fail" alert>
          {error ?? "This task could not be found."}
        </Notice>
      ) : (
        <div className="flex flex-col gap-5">
          {readOnly && (
            <Notice icon={<Archive />}>
              {task.projectArchivedAt !== null && task.archivedAt === null
                ? `Archived with its project · ${dateText.format(task.projectArchivedAt)}.`
                : `Archived after 24 hours in ${statusLabels[task.status]} · ${dateText.format(task.archivedAt ?? 0)}.`}{" "}
              {task.projectArchivedAt !== null
                ? "Restore the project to change it."
                : "Move it to an open status to reopen it."}
            </Notice>
          )}
          <dl className="grid grid-cols-4 gap-3 text-sm max-[560px]:grid-cols-2">
            <div className="flex flex-col gap-1">
              <dt className="text-xs text-muted-foreground">Status</dt>
              <dd>
                {task.projectArchivedAt !== null ? (
                  <StatusBadge status={task.status} />
                ) : (
                  <StatusChoice
                    value={task.status}
                    disabled={busy}
                    options={taskStatuses}
                    change={(next) => {
                      if (next === task.status) return;
                      if (next === "wont_do") setRejecting(true);
                      else
                        void act(
                          () =>
                            work({
                              kind: "taskUpdate",
                              agentId: agent.id,
                              taskId: task.id,
                              patch: { status: next },
                            }),
                          true,
                        );
                    }}
                  />
                )}
              </dd>
            </div>
            <div className="flex flex-col gap-1">
              <dt className="text-xs text-muted-foreground">Project</dt>
              <dd className="[overflow-wrap:anywhere]">
                {project?.name ?? "Unknown"}
              </dd>
            </div>
            <div className="flex flex-col gap-1">
              <dt className="text-xs text-muted-foreground">Reporter</dt>
              <dd>{authorName(task.reporter, agent.name)}</dd>
            </div>
            <div className="flex flex-col gap-1">
              <dt className="text-xs text-muted-foreground">Created</dt>
              <dd className="tabular-nums">
                {dateText.format(task.createdAt)}
              </dd>
            </div>
          </dl>
          {!readOnly && task.status === "idea" && (
            <p className="text-sm text-muted-foreground">
              Still an idea. Discuss it in a chat of {project?.name}, or move it
              on yourself with Status.
            </p>
          )}
          {!readOnly && isTerminal(task.status) && task.dueAt !== null && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Clock aria-hidden="true" className="size-3.5" />
              Archives on {dateTimeText.format(task.dueAt)}.
            </p>
          )}
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!dirty || !title.trim()) return;
              void act(() =>
                work({
                  kind: "taskUpdate",
                  agentId: agent.id,
                  taskId: task.id,
                  patch: {
                    title: title.trim(),
                    description: description.trim(),
                    priority,
                    links: linksOf(links),
                  },
                }),
              );
            }}
          >
            <Field label="Title">
              {(id) => (
                <Input
                  id={id}
                  maxLength={200}
                  required
                  disabled={readOnly}
                  value={title}
                  onChange={(event) => setTitle(event.currentTarget.value)}
                />
              )}
            </Field>
            <Field label="Description">
              {(id) => (
                <Textarea
                  id={id}
                  rows={3}
                  maxLength={8000}
                  disabled={readOnly}
                  value={description}
                  placeholder="No description."
                  onChange={(event) =>
                    setDescription(event.currentTarget.value)
                  }
                />
              )}
            </Field>
            <Field label="Priority">
              {(id) => (
                <Choice
                  id={id}
                  label="Priority"
                  hideLabel={false}
                  value={priority}
                  disabled={readOnly}
                  options={priorityOptions}
                  change={setPriority}
                  className="w-40"
                />
              )}
            </Field>
            <LinkFields form={links} change={setLinks} disabled={readOnly} />
            {task.originChatId && (
              <p className="text-sm">
                <Button
                  variant="link"
                  className="h-auto p-0"
                  onClick={() => openChat(task.originChatId!)}
                >
                  <MessagesSquare aria-hidden="true" />
                  Open the chat it came from
                </Button>
              </p>
            )}
            {!readOnly && (
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  disabled={!dirty || busy}
                  onClick={() => show(task)}
                >
                  Discard changes
                </Button>
                <Button type="submit" disabled={!dirty || busy}>
                  Save changes
                </Button>
              </div>
            )}
          </form>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <section
            aria-label="Task activity"
            className="flex flex-col gap-3 border-t pt-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[13.5px] tracking-[-0.005em]">
                Activity · {task.thread.length}{" "}
                {task.thread.length === 1 ? "comment" : "comments"},{" "}
                {task.history.length} status{" "}
                {task.history.length === 1 ? "change" : "changes"}
              </h3>
              <span className="text-xs text-muted-foreground">
                Comments are searchable in {project?.name}
              </span>
            </div>
            {task.thread.length || task.history.length ? (
              <ol className="flex flex-col gap-3">
                {activity(task).map((item) =>
                  item.kind === "comment" ? (
                    <li
                      key={item.entry.id}
                      data-activity="comment"
                      className="flex flex-col gap-1"
                    >
                      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <strong className="font-semibold text-foreground">
                          {authorName(item.entry.author, agent.name)}
                        </strong>
                        <time
                          dateTime={new Date(item.at).toISOString()}
                          className="tabular-nums"
                        >
                          {dateTimeText.format(item.at)}
                        </time>
                        {item.entry.kind === "wont_do_reason" && (
                          <StatusBadge status="wont_do" />
                        )}
                      </p>
                      <p className="font-read text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {item.entry.body}
                      </p>
                    </li>
                  ) : (
                    <li
                      key={item.entry.id}
                      data-activity="status"
                      className="flex flex-col gap-1 border-l-2 pl-3"
                    >
                      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <strong className="font-semibold text-foreground">
                          {authorName(item.entry.actor, agent.name)}
                        </strong>
                        <span>changed the status</span>
                        <StatusBadge status={item.entry.from} />
                        <ArrowRight aria-label="to" className="size-3" />
                        <StatusBadge status={item.entry.to} />
                        <time
                          dateTime={new Date(item.at).toISOString()}
                          className="tabular-nums"
                        >
                          {dateTimeText.format(item.at)}
                        </time>
                      </p>
                      {item.entry.reason && (
                        <p className="font-read text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {item.entry.reason}
                        </p>
                      )}
                    </li>
                  ),
                )}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">No activity yet.</p>
            )}
            {!readOnly && (
              <form
                className="flex flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!comment.trim()) return;
                  void act(() =>
                    work({
                      kind: "taskComment",
                      agentId: agent.id,
                      taskId: task.id,
                      body: comment.trim(),
                    }),
                  ).then((ok) => {
                    if (ok) setComment("");
                  });
                }}
              >
                <Field label="Add comment">
                  {(id) => (
                    <Textarea
                      id={id}
                      rows={2}
                      maxLength={4000}
                      value={comment}
                      onChange={(event) =>
                        setComment(event.currentTarget.value)
                      }
                    />
                  )}
                </Field>
                <div>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy || !comment.trim()}
                  >
                    Post comment
                  </Button>
                </div>
              </form>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}

export function NewIdeaDialog({
  agent,
  projects,
  projectId,
  close,
  created,
}: {
  agent: ChatAgent;
  projects: Project[];
  projectId?: string;
  close(): void;
  created(task: TaskDetail): void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [project, setProject] = useState(projectId ?? projects[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || !project) return;
    setBusy(true);
    setError(undefined);
    try {
      created(
        await work({
          kind: "taskCreate",
          agentId: agent.id,
          draft: {
            projectId: project,
            title: title.trim(),
            description: description.trim(),
            priority,
            links: {},
          },
        }),
      );
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  }
  return (
    <Modal title="New idea" close={close}>
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
        <Field label="Title">
          {(id) => (
            <Input
              id={id}
              data-autofocus
              required
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.currentTarget.value)}
            />
          )}
        </Field>
        <Field label="Description">
          {(id) => (
            <Textarea
              id={id}
              rows={3}
              maxLength={8000}
              value={description}
              onChange={(event) => setDescription(event.currentTarget.value)}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Priority">
            {(id) => (
              <Choice
                id={id}
                label="Priority"
                hideLabel={false}
                value={priority}
                options={priorityOptions}
                change={setPriority}
                className="w-full"
              />
            )}
          </Field>
          <Field label="Project">
            {(id) => (
              <Choice
                id={id}
                label="Project"
                hideLabel={false}
                value={project}
                options={projects.map((item) => ({
                  value: item.id,
                  label: item.name,
                }))}
                change={setProject}
                className="w-full"
              />
            )}
          </Field>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !title.trim()}>
            Add idea
          </Button>
        </div>
      </form>
    </Modal>
  );
}
