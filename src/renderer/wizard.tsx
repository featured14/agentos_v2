import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Lock } from "lucide-react";
import { draft as validate, name, runtimes, type Draft } from "../shared/draft";
import type { ChatAgent } from "../shared/shell";
import { AccessStep, type PickedFolder } from "./access-step";
import {
  IdentityStep,
  PresetStep,
  ReviewStep,
  RuntimeStep,
} from "./setup-fields";
import { Button } from "./ui/controls";
import { Badge } from "./ui/feedback";

const steps = [
  [
    "Preset",
    "Choose a preset",
    "Choose a starting point for your local chat agent.",
  ],
  [
    "Identity",
    "Set the identity",
    "Name your agent and decide how it should work.",
  ],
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
  blocked,
  cancel,
  activated,
  setWorking,
}: {
  blocked?: string;
  cancel(): void;
  activated(agent: ChatAgent): void;
  setWorking(busy: boolean): void;
}) {
  const [draft, setDraft] = useState<Draft>(() => ({
    name: "",
    revisionId: crypto.randomUUID(),
    preset: "personal",
    color: "Teal",
    persona:
      "Help with planning, research and everyday work. Be practical and concise.",
    runtime: "claude",
    model: runtimes.claude.models[0],
    effort: "medium",
    fullAccess: false,
    folders: [],
  }));
  const [folders, setFolders] = useState<PickedFolder[]>([]);
  const [step, setStep] = useState(0);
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
  async function next() {
    if (busy || picking) return;
    if (step === 1 && !name.safeParse(draft.name).success) {
      setError("Enter a name for your agent.");
      document.querySelector<HTMLInputElement>("[name=agent-name]")?.focus();
      return;
    }
    setError("");
    if (step < steps.length - 1) {
      setStep(step + 1);
      return;
    }
    if (blocked) return;
    const candidate = {
      ...draft,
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
    <div className="work-body wizard-area">
      <section className="wizard" aria-labelledby="step-title">
        <header className="wizard-status row spread">
          <span className="overline">Agent setup</span>
          <Badge>
            Step {step + 1} of {steps.length}
          </Badge>
        </header>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void next();
          }}
        >
          <div className="wizard-body">
            <nav className="steps" aria-label="Setup progress">
              <ol>
                {steps.map(([label], index) => (
                  <li
                    key={label}
                    className="step-item"
                    aria-current={index === step ? "step" : undefined}
                  >
                    <span className="step-index">
                      {index < step ? (
                        <Check aria-label="Completed" />
                      ) : (
                        index + 1
                      )}
                    </span>
                    <span className="step-name">{label}</span>
                  </li>
                ))}
              </ol>
            </nav>
            <div className="form-page">
              <header className="form-head stack">
                <h2 id="step-title" ref={heading} tabIndex={-1}>
                  {current[1]}
                </h2>
                <p className="muted">{current[2]}</p>
              </header>
              {step === 0 && <PresetStep draft={draft} update={update} />}
              {step === 1 && (
                <IdentityStep draft={draft} update={update} invalid={!!error} />
              )}
              {step === 2 && <RuntimeStep draft={draft} update={update} />}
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
                <ReviewStep draft={draft} folders={folders} blocked={blocked} />
              )}
              {error && (
                <p
                  id="setup-error"
                  className="fail small field-note"
                  role="alert"
                >
                  {error}
                </p>
              )}
            </div>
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
                    setStep(step - 1);
                  }}
                >
                  <ArrowLeft />
                  Back
                </Button>
              )}
              <Button
                type="submit"
                disabled={busy || picking || (step === 4 && !!blocked)}
              >
                {step === 4 ? (
                  <>
                    {busy ? "Confirming…" : "Activate"}
                    <Lock />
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
      </section>
    </div>
  );
}
