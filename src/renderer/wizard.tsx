import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Lock } from "lucide-react";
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
import { Badge } from "./ui/feedback";
import { DialogHeader } from "./agent-dialog";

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

export function Wizard({
  edit,
  blocked: unavailable,
  touchId,
  runtimeState,
  cancel,
  activated,
  setWorking,
  setDirty,
}: {
  edit?: AgentEdit;
  blocked?: string;
  /** Whether native Touch ID confirmation is available on this Mac. */
  touchId: boolean;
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
  // Only turning Full access on asks for native confirmation.
  const enablesFullAccess = draft.fullAccess && !edit?.draft.fullAccess;
  const blocked =
    unavailable ??
    (enablesFullAccess && !touchId
      ? "Touch ID confirmation is unavailable on this Mac. Turn off Full access to save without it."
      : undefined);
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
  const heading = useRef<HTMLHeadingElement>(null);
  const current = steps[step] ?? steps[0];
  useEffect(() => {
    heading.current?.focus();
  }, [step]);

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
    if (step === 0 && !name.safeParse(draft.name).success) {
      setError("Enter a name for your agent.");
      document.querySelector<HTMLInputElement>("[name=agent-name]")?.focus();
      return;
    }
    if (step === 0 && draft.persona.length > 8000) {
      setError("Shorten the persona to 8,000 characters or fewer.");
      return;
    }
    setError("");
    if (step === 2 && !bindingReady) {
      setError("Choose a connected account and a supported model and effort.");
      return;
    }
    if (step < steps.length - 1) {
      setDirection(1);
      setStep(step + 1);
      return;
    }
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
    setBusy(true);
    setWorking(true);
    try {
      const result = await window.shell.activate(input.data);
      if ("agent" in result) activated(result.agent);
      else setError(result.error);
    } catch {
      setError("Activation is unavailable. Try again.");
    } finally {
      setBusy(false);
      setWorking(false);
    }
  }

  return (
    <>
      <DialogHeader
        title={edit ? "Edit agent" : "Add agent"}
        description={
          edit
            ? "Update this agent’s configuration."
            : "Set up a local chat agent."
        }
      >
        <Badge>
          Step {step + 1} of {steps.length}
        </Badge>
      </DialogHeader>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void next();
        }}
      >
        <div className="wizard-body min-h-0 flex-1 overflow-auto">
          <nav className="steps" aria-label="Setup progress">
            <ol>
              {steps.map(([label], index) => (
                <li
                  key={label}
                  className="step-item relative transition-colors duration-200"
                  aria-current={index === step ? "step" : undefined}
                >
                  {/* The highlight glides from step to step. */}
                  {index === step && (
                    <motion.span
                      layoutId="wizard-step"
                      aria-hidden="true"
                      className="absolute inset-0 rounded-md bg-accent"
                      transition={reduce ? instant : glide}
                    />
                  )}
                  <span className="step-index relative transition-colors duration-200">
                    {index < step ? (
                      <Check aria-label="Completed" />
                    ) : (
                      index + 1
                    )}
                  </span>
                  <span className="step-name relative">{label}</span>
                </li>
              ))}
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
                {edit && step === 4 ? "Review and save" : current[1]}
              </h3>
              <p className="muted">{current[2]}</p>
            </header>
            {step === 0 && (
              <IdentityStep
                draft={draft}
                update={update}
                invalid={!!error && !name.safeParse(draft.name).success}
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
                confirm={enablesFullAccess}
                blocked={
                  blocked ??
                  (!bindingReady
                    ? "The selected account or model is unavailable. Go back to Runtime."
                    : undefined)
                }
              />
            )}
            <Reveal show={!!error}>
              <p
                id="setup-error"
                className="fail small field-note"
                role="alert"
              >
                {error}
              </p>
            </Reveal>
          </motion.div>
        </div>
        <footer className="wizard-footer row spread">
          <Button variant="ghost" disabled={busy || picking} onClick={cancel}>
            Cancel
          </Button>
          <div className="row">
            {step > 0 && (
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
            <Button
              type="submit"
              disabled={
                busy || picking || (step === 4 && (!!blocked || !bindingReady))
              }
            >
              {step === 4 ? (
                <>
                  {busy
                    ? enablesFullAccess
                      ? "Confirming…"
                      : "Saving…"
                    : edit
                      ? "Save changes"
                      : "Activate"}
                  {enablesFullAccess && <Lock />}
                </>
              ) : (
                <>
                  Continue
                  <ArrowRight />
                </>
              )}
            </Button>
          </div>
        </footer>
      </form>
    </>
  );
}
