import { Lock } from "lucide-react";
import { runtimes, type Draft } from "../shared/draft";
import { Field, Input } from "./ui/controls";
import { Choice, ModelFields } from "./model-fields";
import {
  initialSelection,
  type Account,
  type RuntimeState,
} from "../shared/runtimes";
import { AgentAvatar, Notice, agentColour } from "./ui/feedback";
import type { PickedFolder } from "./access-step";
import { ColourPicker } from "./colour-picker";
import { PersonaEditor } from "./persona-editor";
import { markdownStyles, SafeMarkdown } from "./safe-markdown";

type Update = (patch: Partial<Draft>) => void;
export function IdentityStep({
  draft,
  update,
  invalid,
}: {
  draft: Draft;
  update: Update;
  invalid: boolean;
}) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-6">
        <AgentAvatar
          name={draft.name}
          color={draft.color}
          className="size-24 text-3xl"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <Field label="Name">
            {(id) => (
              <Input
                id={id}
                name="agent-name"
                maxLength={100}
                className="max-w-sm"
                value={draft.name}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? "setup-error" : undefined}
                onChange={(e) => update({ name: e.currentTarget.value })}
                placeholder="e.g. Mira"
              />
            )}
          </Field>
          <ColourPicker
            value={draft.color}
            change={(color) => update({ color })}
          />
        </div>
      </div>
      <Field
        label="Persona prompt (optional)"
        help="The persona shapes behaviour. It cannot grant permissions."
      >
        {(id, help) => (
          <PersonaEditor
            id={id}
            help={help}
            value={draft.persona}
            change={(persona) => update({ persona })}
          />
        )}
      </Field>
    </div>
  );
}

export function RuntimeStep({
  draft,
  update,
  accounts,
  defaults,
}: {
  draft: Draft;
  update: Update;
  accounts: Account[];
  defaults: RuntimeState["defaults"];
}) {
  const current = accounts.find((a) => a.id === draft.accountId);
  const candidates = accounts.filter((a) => a.runtime === draft.runtime);
  function choose(account?: Account) {
    if (account)
      update({
        runtime: account.runtime,
        accountId: account.id,
        ...initialSelection(account, defaults[account.runtime]),
      });
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[5rem_minmax(0,1fr)_5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-4">
        <Choice
          inline="cells"
          label="Runtime"
          value={draft.runtime}
          options={Object.entries(runtimes)
            .filter(([id]) => accounts.some((a) => a.runtime === id))
            .map(([id, runtime]) => ({ id, label: runtime.label }))}
          change={(id) => {
            const matching = accounts.filter((a) => a.runtime === id);
            choose(matching.find((a) => a.isDefault) ?? matching[0]);
          }}
        />
        <Choice
          inline="cells"
          label="Account"
          value={current?.id ?? ""}
          options={candidates.map((a) => ({ id: a.id, label: a.label }))}
          change={(id) => choose(candidates.find((a) => a.id === id))}
        />
        <ModelFields
          inline="cells"
          models={current?.models ?? []}
          choice={draft}
          change={update}
        />
      </div>
      {(!current || current.modelError) && (
        <p className="text-sm text-muted-foreground">
          {current?.models.length
            ? "Showing the last known models. Refresh the catalog in Settings."
            : "Connect an account with an available model catalog in Settings to continue."}
        </p>
      )}
    </div>
  );
}

export function ReviewStep({
  draft,
  folders,
  blocked,
  confirm,
  account,
}: {
  draft: Draft;
  folders: PickedFolder[];
  blocked?: string;
  /** Whether saving turns Full access on, which needs native confirmation. */
  confirm: boolean;
  account?: Account;
}) {
  return (
    <div className="flex flex-col gap-4">
      <dl className="divide-y rounded-lg border text-sm">
        {[
          [
            "Identity",
            <span className="flex h-6 items-center gap-2">
              <AgentAvatar
                name={draft.name}
                color={draft.color}
                className="size-6 text-xs"
              />
              <span className="font-medium">{draft.name}</span>
              <span className="font-mono text-xs text-muted-foreground">
                {agentColour(draft.color)}
              </span>
            </span>,
          ],
          [
            "Persona",
            draft.persona ? (
              <div
                className={`${markdownStyles} max-h-64 min-w-0 overflow-y-auto rounded-md border bg-muted/30 px-3 py-2 break-words`}
                aria-label="Persona preview"
                role="region"
                tabIndex={0}
              >
                <SafeMarkdown breaks>{draft.persona}</SafeMarkdown>
              </div>
            ) : (
              <span className="text-muted-foreground">No custom persona</span>
            ),
          ],
          [
            "Runtime",
            `${runtimes[draft.runtime].label} · ${draft.model} · ${draft.effort ?? "default"} effort`,
          ],
          [
            "Execution",
            `This Mac · ${account?.label ?? "Account unavailable"}`,
          ],
          [
            "File access",
            <div className="flex flex-col gap-1">
              <span>
                {draft.fullAccess ? "Full access" : "Workspace only"} · Agent
                home (read &amp; write)
              </span>
              {folders.map(({ id, path, mode }) => (
                <span key={id} className="font-mono text-xs break-all">
                  {path} ({mode === "read" ? "read only" : "read & write"})
                </span>
              ))}
            </div>,
          ],
          ["Network", "Always-on public web access"],
        ].map(([label, value], index) => (
          <div
            className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-4 px-4 py-3 leading-6"
            key={index}
          >
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0">{value}</dd>
          </div>
        ))}
      </dl>
      {(blocked || confirm) && (
        <Notice icon={<Lock />} tone={blocked ? "warning" : ""}>
          {blocked ?? (
            <>
              <strong>Native confirmation is required</strong> to turn on Full
              access. Saving stores this configuration. No process starts.
            </>
          )}
        </Notice>
      )}
    </div>
  );
}
