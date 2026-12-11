import { useEffect, useState, type FormEvent } from "react";
import {
  Archive,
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
  type TaskDetail,
  type TaskLinks,
  type TaskPriority,
  type TaskStatus,
} from "../../shared/tasks";
import { Button, Field, Input, Textarea } from "../ui/controls";
import { Notice } from "../ui/feedback";
import { Modal } from "../ui/modal";
import { authorName, dateText, dateTimeText, errorText, work } from "./api";
import { Choice, StatusBadge } from "./parts";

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

/** Statuses the user may pick for a task, as the board rules allow. */
function statusChoices(task: TaskDetail): TaskStatus[] {
  if (isTerminal(task.status) && task.closedFrom === "idea")
    return [task.status, "idea"];
  return taskStatuses.filter((status) => status !== "idea");
}

/** Asks for the required reason before a task moves to Won't Do. */
function WontDoForm({
  agentId,
  task,
  cancel,
  done,
}: {
  agentId: string;
  task: TaskDetail;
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
  async function act(run: () => Promise<TaskDetail>) {
    setBusy(true);
    setError(undefined);
    try {
      show(await run());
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
      <Modal
        title="Move to Won’t Do?"
        kicker={task.title}
        close={() => setRejecting(false)}
      >
        <WontDoForm
          agentId={agent.id}
          task={task}
          cancel={() => setRejecting(false)}
          done={(next) => {
            show(next);
            changed();
            setRejecting(false);
          }}
        />
      </Modal>
    );
  return (
    <Modal
      wide
      title={task ? `#${task.number} ${task.title}` : "Task"}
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
              Comments and links are kept.
            </Notice>
          )}
          <dl className="grid grid-cols-4 gap-3 text-sm max-[560px]:grid-cols-2">
            <div className="flex flex-col gap-1">
              <dt className="text-xs text-muted-foreground">Status</dt>
              <dd>
                {readOnly || task.status === "idea" ? (
                  <StatusBadge status={task.status} />
                ) : (
                  <Choice<TaskStatus>
                    label="Status"
                    value={task.status}
                    disabled={busy}
                    options={statusChoices(task).map((value) => ({
                      value,
                      label:
                        value === "idea"
                          ? "Reopen as Idea"
                          : statusLabels[value],
                    }))}
                    change={(next) => {
                      if (next === task.status) return;
                      if (next === "wont_do") setRejecting(true);
                      else
                        void act(() =>
                          work({
                            kind: "taskUpdate",
                            agentId: agent.id,
                            taskId: task.id,
                            patch: { status: next },
                          }),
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
              <dd>{dateText.format(task.createdAt)}</dd>
            </div>
          </dl>
          {!readOnly && task.status === "idea" && (
            <div className="flex flex-col gap-2 rounded-xl border bg-card p-4">
              <h3 className="font-medium">Still an idea</h3>
              <p className="text-sm text-muted-foreground">
                Discuss or investigate it in a chat of {project?.name}. It moves
                to To Do only when {agent.name} confirms what the work includes.
              </p>
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => setRejecting(true)}
                >
                  Won’t Do
                </Button>
              </div>
            </div>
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
            aria-label="Task comments"
            className="flex flex-col gap-3 border-t pt-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-medium">Comments · {task.thread.length}</h3>
              <span className="text-xs text-muted-foreground">
                Searchable in {project?.name}
              </span>
            </div>
            {task.thread.length ? (
              <ol className="flex flex-col gap-3">
                {task.thread.map((entry) => (
                  <li key={entry.id} className="flex flex-col gap-1">
                    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <strong className="font-semibold text-foreground">
                        {authorName(entry.author, agent.name)}
                      </strong>
                      <time dateTime={new Date(entry.createdAt).toISOString()}>
                        {dateTimeText.format(entry.createdAt)}
                      </time>
                      {entry.kind === "wont_do_reason" && (
                        <StatusBadge status="wont_do" />
                      )}
                    </p>
                    <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {entry.body}
                    </p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">No comments yet.</p>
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
    <Modal
      title="New idea"
      description={`New work starts as an Idea on ${agent.name}’s board. It moves to To Do once ${agent.name} confirms the scope.`}
      close={close}
    >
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
          <Field
            label="Project"
            help="A task stays in its project; it can’t move later."
          >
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
