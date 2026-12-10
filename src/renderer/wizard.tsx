import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, CircleAlert, Lock } from "lucide-react";
import { motion } from "motion/react";
import { draft as validate, name, type Draft } from "../shared/draft";
import {
  accepts,
  connectedAccounts,
  initialSelection,
  type RuntimeState,
} from "../shared/runtimes";
import { AvatarStep, uploadAvatar, type AvatarSlots } from "./avatar-step";
import type { AgentEdit, ChatAgent } from "../shared/shell";
import { AccessStep, type PickedFolder } from "./access-step";
import { IdentityStep, ReviewStep, RuntimeStep } from "./setup-fields";
import { glide, instant, Reveal, slide, useReduceMotion } from "./lib/motion";
import { Button } from "./ui/controls";
import { Badge, Notice } from "./ui/feedback";
import { DialogHeader } from "./agent-dialog";
import { firstInvalidSection, sectionError } from "./agent-sections";

const steps = [
  [
    "Identity",
    "Set the identity",
    "Name your agent and decide how it should work.",
  ],
  ["Avatar", "Choose an avatar", "Add an optional image or activity clips."],
  [
    "Runtime",
    "Choose a runtime",
    "Choose the runtime this agent would use on this Mac.",
  ],
  [
    "Access",
    "Set workspace access",
    "Choose which folders the agent can read or change.",
  ],
  [
    "Review",
    "Review and activate",
    "Confirm the settings and effective permissions before activation.",
  ],
] as const;

/** Editing opens the sections like tabs, so they are named, not steps. */
const editSteps: Record<number, readonly [string, string]> = {
  4: [
    "Summary",
    "The settings and effective permissions this agent runs with.",
  ],
};

export function Wizard({
  edit,
  blocked,
  remove,
  runtimeState,
  cancel,
  activated,
  setWorking,
  setDirty,
}: {
  edit?: AgentEdit;
  blocked?: string;
  /** Asks to delete the agent being edited. */
  remove?: () => void;
  runtimeState?: RuntimeState;
  cancel(): void;
  activated(agent: ChatAgent): void;
  setWorking(busy: boolean): void;
  /** Whether the settings differ from the ones the wizard opened with. */
  setDirty(dirty: boolean): void;
}) {
  const accounts = connectedAccounts(runtimeState);
  const [draft, setDraft] = useState<Draft>(() => {
    if (edit) return { ...edit.draft, revisionId: crypto.randomUUID() };
    const first = accounts.find((a) => a.isDefault) ?? accounts[0];
    return {
      name: "",
      revisionId: crypto.randomUUID(),
      preset: "blank",
      color: "Teal",
      persona: "",
      runtime: first?.runtime ?? "claude",
      accountId: first?.id ?? "",
      ...(first
        ? initialSelection(first, runtimeState?.defaults[first.runtime])
        : { model: "", effort: null }),
      fullAccess: false,
      folders: [],
    };
  });
  const account = accounts.find((a) => a.id === draft.accountId);
  const bindingReady = !!account && accepts(account, draft);
  const [initialSlots] = useState<AvatarSlots>(() =>
    Object.fromEntries(
      Object.entries(edit?.draft.avatars ?? {}).map(([state, id]) => [
        state,
        { id },
      ]),
    ),
  );
  const slots = useRef<AvatarSlots>(initialSlots);
  const [, renderSlots] = useState<AvatarSlots>({});
  useEffect(
    () => () => {
      for (const clip of Object.values(slots.current)) {
        if (!clip.url) continue;
        URL.revokeObjectURL(clip.url);
        void window.shell.avatarDiscard(clip.id).catch(() => undefined);
      }
    },
    [],
  );
  const [folders, setFolders] = useState<PickedFolder[]>(edit?.folders ?? []);
  // Everything the user can change, without the per-attempt revision ID.
  const snapshot = JSON.stringify([
    { ...draft, revisionId: undefined },
    folders,
    Object.entries(slots.current).map(([state, { id }]) => [state, id]),
  ]);
  const [initial] = useState(snapshot);
  const dirty = snapshot !== initial;
  useEffect(() => setDirty(dirty), [dirty, setDirty]);
  const [step, setStep] = useState(0);
  // +1 going forward, -1 going back: the next step slides in from that side.
  const [direction, setDirection] = useState(1);
  const reduce = useReduceMotion();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const lastAttempt = useRef<{ settings: string; revisionId: string } | null>(
    null,
  );
  // Edit mode: set by a failed Save, so each section shows what blocks it.
  const [checked, setChecked] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // Where focus goes once a step or section opens: wizard steps move it to
  // their heading, edit tabs keep it on the tab.
  const focusOnOpen = useRef<"heading" | "name" | null>("heading");
  const current = steps[step] ?? steps[0];
  // Edit tabs are headed by their name; the wizard by what to do next.
  const [title, description] = edit
    ? [editSteps[step]?.[0] ?? current[0], editSteps[step]?.[1] ?? current[2]]
    : [current[1], current[2]];
  const sectionMessage =
    edit && checked ? sectionError(step, draft, bindingReady) : "";
  useEffect(() => {
    if (focusOnOpen.current === "heading") heading.current?.focus();
    if (focusOnOpen.current === "name")
      document.querySelector<HTMLInputElement>("[name=agent-name]")?.focus();
  }, [step]);
  const refocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (busy) return;
    refocus.current?.focus({ preventScroll: true });
    refocus.current = null;
  }, [busy]);
  function open(section: number) {
    if (section === step) return;
    setError("");
    setDirection(section > step ? 1 : -1);
    setStep(section);
  }

  function update(patch: Partial<Draft>) {
    setError("");
    setDraft((current) => ({ ...current, ...patch }));
  }
  async function pick() {
    setPicking(true);
    setError("");
    try {
      const folder = await window.shell.folder();
      if (folder)
        setFolders((current) =>
          current.some(({ id }) => id === folder.id)
            ? current
            : [...current, { ...folder, mode: "read" }],
        );
    } catch {
      setError("The folder could not be opened. Try again.");
    } finally {
      setPicking(false);
    }
  }
  async function changeAvatar(state: keyof AvatarSlots, file?: File) {
    setPicking(true);
    setWorking(true);
    setError("");
    try {
      const before = slots.current[state];
      const next = file ? await uploadAvatar(state, file) : undefined;
      if (before?.url) {
        URL.revokeObjectURL(before.url);
        void window.shell.avatarDiscard(before.id).catch(() => undefined);
      }
      const updated = { ...slots.current };
      if (next) updated[state] = next;
      else delete updated[state];
      slots.current = updated;
      renderSlots(updated);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "The avatar could not be uploaded.",
      );
    } finally {
      setPicking(false);
      setWorking(false);
    }
  }
  async function next() {
    if (busy || picking) return;
    const problem = sectionError(step, draft, bindingReady);
    if (problem) {
      setError(problem);
      if (step === 0 && !name.safeParse(draft.name).success)
        document.querySelector<HTMLInputElement>("[name=agent-name]")?.focus();
      return;
    }
    setError("");
    if (step < steps.length - 1) {
      setDirection(1);
      setStep(step + 1);
      return;
    }
    await save();
  }
  /** Edit mode: saves from any section, or opens the first one to fix. */
  async function saveEdit() {
    if (busy || picking || !dirty || blocked) return;
    const invalid = firstInvalidSection(draft, bindingReady);
    if (invalid !== -1) {
      setChecked(true);
      focusOnOpen.current =
        invalid === 0 && !name.safeParse(draft.name).success
          ? "name"
          : "heading";
      if (invalid !== step) open(invalid);
      else if (focusOnOpen.current === "name")
        document.querySelector<HTMLInputElement>("[name=agent-name]")?.focus();
      else heading.current?.focus();
      return;
    }
    // The sections go inert while saving, so nothing typed meanwhile is
    // lost; a failed save puts focus back where it was, once they are not.
    const before = document.activeElement;
    await save(before instanceof HTMLElement ? before : null);
  }
  /** Activates or saves the agent. If that fails, focus goes back to
   *  `restore` once the dialog is no longer busy. */
  async function save(restore: HTMLElement | null = null) {
    if (blocked || !bindingReady) return;
    const candidate = {
      ...draft,
      avatars: Object.fromEntries(
        Object.entries(slots.current).map(([state, clip]) => [state, clip.id]),
      ),
      folders: folders.map(({ id, mode }) => ({ id, mode })),
    };
    const settings = JSON.stringify(candidate);
    const previous = lastAttempt.current;
    const revisionId = previous
      ? previous.settings === settings
        ? previous.revisionId
        : crypto.randomUUID()
      : candidate.revisionId;
    const input = validate.safeParse({ ...candidate, revisionId });
    if (!input.success) {
      setError("Review the agent settings and try again.");
      return;
    }
    lastAttempt.current = { settings, revisionId };
    refocus.current = restore;
    setBusy(true);
    setWorking(true);
    try {
      const result = await window.shell.activate(input.data);
      if ("agent" in result) {
        refocus.current = null;
        activated(result.agent);
      } else setError(result.error);
    } catch {
      setError("Activation is unavailable. Try again.");
    } finally {
      setBusy(false);
      setWorking(false);
    }
  }

  const errorNote = (
    <Reveal show={!!(error || sectionMessage)}>
      <p
        id="setup-error"
        className={edit ? "fail small pb-4" : "fail small field-note"}
        role="alert"
      >
        {error || sectionMessage}
      </p>
    </Reveal>
  );
  return (
    <>
      <DialogHeader
        title={edit ? `Edit ${edit.draft.name}` : "Add agent"}
        description={
          edit
            ? "Update this agent’s configuration."
            : "Set up a local chat agent."
        }
      >
        {!edit && (
          <Badge>
            Step {step + 1} of {steps.length}
          </Badge>
        )}
      </DialogHeader>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void (edit ? saveEdit() : next());
        }}
      >
        <div
          className="wizard-body min-h-0 flex-1 overflow-auto"
          inert={!!edit && busy}
        >
          <nav
            className="steps"
            aria-label={edit ? "Agent settings" : "Setup progress"}
          >
            <ol>
              {steps.map(([stepLabel], index) => {
                const highlight = index === step && (
                  // The highlight glides from step to step.
                  <motion.span
                    layoutId="wizard-step"
                    aria-hidden="true"
                    className="absolute inset-0 rounded-md bg-accent"
                    transition={reduce ? instant : glide}
                  />
                );
                if (edit) {
                  const invalid =
                    checked && !!sectionError(index, draft, bindingReady);
                  return (
                    <li key={stepLabel}>
                      <button
                        type="button"
                        className="step-item relative w-full text-left transition-colors duration-200 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                        aria-current={index === step ? "true" : undefined}
                        onClick={() => {
                          focusOnOpen.current = null;
                          open(index);
                        }}
                      >
                        {highlight}
                        <span className="relative">
                          {editSteps[index]?.[0] ?? stepLabel}
                        </span>
                        {invalid && (
                          <>
                            <CircleAlert
                              aria-hidden="true"
                              className="relative ml-auto size-4 text-destructive"
                            />
                            <span className="sr-only">(needs attention)</span>
                          </>
                        )}
                      </button>
                    </li>
                  );
                }
                return (
                  <li
                    key={stepLabel}
                    className="step-item relative transition-colors duration-200"
                    aria-current={index === step ? "step" : undefined}
                  >
                    {highlight}
                    <span className="step-index relative transition-colors duration-200">
                      {index < step ? (
                        <Check aria-label="Completed" />
                      ) : (
                        index + 1
                      )}
                    </span>
                    <span className="step-name relative">{stepLabel}</span>
                  </li>
                );
              })}
            </ol>
          </nav>
          {/* Keyed by step: each step slides in from the side it comes
                from. No exit animation, so nothing waits on the old step. */}
          <motion.div
            key={step}
            className="form-page"
            custom={direction}
            variants={slide}
            initial="enter"
            animate="center"
          >
            <header className="form-head stack">
              <h3 id="step-title" ref={heading} tabIndex={-1}>
                {title}
              </h3>
              <p className="muted">{description}</p>
            </header>
            {/* Editing sections can be tall, so their errors come first. */}
            {edit && errorNote}
            {step === 0 && (
              <IdentityStep
                draft={draft}
                update={update}
                invalid={
                  (!!error || !!sectionMessage) &&
                  !name.safeParse(draft.name).success
                }
              />
            )}
            {step === 1 && (
              <AvatarStep
                agentId={draft.edit?.agentId}
                name={draft.name}
                slots={slots.current}
                color={draft.color}
                busy={picking}
                change={(state, file) => void changeAvatar(state, file)}
              />
            )}
            {step === 2 && (
              <RuntimeStep
                draft={draft}
                update={update}
                accounts={accounts}
                defaults={runtimeState?.defaults ?? {}}
              />
            )}
            {step === 3 && (
              <AccessStep
                folders={folders}
                fullAccess={draft.fullAccess}
                picking={picking}
                pick={() => void pick()}
                update={setFolders}
                toggle={(fullAccess) => update({ fullAccess })}
              />
            )}
            {step === 4 && (
              <ReviewStep
                draft={draft}
                folders={folders}
                account={account}
                blocked={
                  blocked ??
                  (!bindingReady
                    ? edit
                      ? "The selected account or model is unavailable. Choose another in Runtime."
                      : "The selected account or model is unavailable. Go back to Runtime."
                    : undefined)
                }
              />
            )}
            {edit && blocked && step !== 4 && (
              <div className="mt-4">
                <Notice icon={<Lock />} tone="warning">
                  {blocked}
                </Notice>
              </div>
            )}
            {!edit && errorNote}
          </motion.div>
        </div>
        <footer className="wizard-footer row spread">
          {remove ? (
            <Button
              variant="destructive"
              size="sm"
              disabled={busy || picking}
              onClick={remove}
              data-delete-agent
            >
              Delete agent
            </Button>
          ) : (
            <Button variant="ghost" disabled={busy || picking} onClick={cancel}>
              Cancel
            </Button>
          )}
          <div className="row">
            {remove && (
              <Button
                variant="ghost"
                disabled={busy || picking}
                onClick={cancel}
              >
                Cancel
              </Button>
            )}
            {!edit && step > 0 && (
              <Button
                variant="outline"
                disabled={busy || picking}
                onClick={() => {
                  setError("");
                  setDirection(-1);
                  setStep(step - 1);
                }}
              >
                <ArrowLeft />
                Back
              </Button>
            )}
            {edit ? (
              <Button
                type="submit"
                disabled={busy || picking || !dirty || !!blocked}
              >
                {busy ? "Saving…" : "Save changes"}
              </Button>
            ) : (
              <Button
                type="submit"
                disabled={
                  busy ||
                  picking ||
                  (step === 4 && (!!blocked || !bindingReady))
                }
              >
                {step === 4 ? (
                  <>{busy ? "Saving…" : "Activate"}</>
                ) : (
                  <>
                    Continue
                    <ArrowRight />
                  </>
                )}
              </Button>
            )}
          </div>
        </footer>
      </form>
    </>
  );
}
