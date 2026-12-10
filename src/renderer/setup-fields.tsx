import { Bot, Lock } from "lucide-react";
import { runtimes, type Draft } from "../shared/draft";
import { Field, Input } from "./ui/controls";
import { Choice, ModelFields } from "./model-fields";
import {
  initialSelection,
  type Account,
  type RuntimeState,
} from "../shared/runtimes";
import { Avatar, Notice, agentColour } from "./ui/feedback";
import type { PickedFolder } from "./access-step";

import {
  Avatar as PreviewAvatar,
  AvatarFallback,
} from "./components/ui/avatar";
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
    <div className="stack">
      <div className="flex flex-wrap items-start gap-3">
        <PreviewAvatar size="lg" aria-hidden="true">
          <AvatarFallback
            className="text-background"
            style={{ backgroundColor: agentColour(draft.color) }}
          >
            <Bot className="size-5" />
          </AvatarFallback>
        </PreviewAvatar>
        <Field label="Name">
          {(id) => (
            <Input
              id={id}
              name="agent-name"
              maxLength={100}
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
    <div className="stack">
      <div className="grid grid-cols-2 gap-3">
        <Choice
          inline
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
          inline
          label="Account"
          value={current?.id ?? ""}
          options={candidates.map((a) => ({ id: a.id, label: a.label }))}
          change={(id) => choose(candidates.find((a) => a.id === id))}
        />
      </div>
      <ModelFields
        inline
        models={current?.models ?? []}
        choice={draft}
        change={update}
      />
      {(!current || current.modelError) && (
        <p className="small muted">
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
  account,
}: {
  draft: Draft;
  folders: PickedFolder[];
  blocked?: string;
  account?: Account;
}) {
  return (
    <div className="stack">
      <dl className="summary">
        {[
          [
            "Identity",
            <span className="row">
              <Avatar color={draft.color} />
              <strong>{draft.name}</strong> · {draft.color}
            </span>,
          ],
          [
            "Persona",
            <div
              className={`${markdownStyles} min-w-0 break-words`}
              aria-label="Persona preview"
            >
              {draft.persona ? (
                <SafeMarkdown>{draft.persona}</SafeMarkdown>
              ) : (
                "No custom persona"
              )}
            </div>,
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
            <>
              {draft.fullAccess ? "Full access" : "Workspace only"} · Agent home
              (read &amp; write)
              {folders.map(({ id, path, mode }) => (
                <p key={id}>
                  {path} ({mode === "read" ? "read only" : "read & write"})
                </p>
              ))}
            </>,
          ],
          ["Network", "Always-on public web access"],
        ].map(([label, value], index) => (
          <div className="summary-row" key={index}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Notice icon={<Lock />} tone={blocked ? "warning" : ""}>
        {blocked ?? (
          <>
            <strong>Native confirmation is required.</strong> Activation saves
            this configuration. No process starts.
          </>
        )}
      </Notice>
    </div>
  );
}
