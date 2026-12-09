import { Lock } from "lucide-react";
import { useId, useState } from "react";
import { colors, hex, runtimes, type Draft } from "../shared/draft";
import { Button, Field, Input, Textarea } from "./ui/controls";
import { Choice, ModelFields } from "./model-fields";
import {
  initialSelection,
  type Account,
  type RuntimeState,
} from "../shared/runtimes";
import { Avatar, Notice } from "./ui/feedback";
import type { PickedFolder } from "./access-step";

type Update = (patch: Partial<Draft>) => void;
function ColourPicker({
  value,
  change,
}: {
  value: Draft["color"];
  change(color: Draft["color"]): void;
}) {
  const id = useId();
  const actual = colors[value as keyof typeof colors] ?? value;
  const [custom, setCustom] = useState<string>(actual);
  return (
    <fieldset className="colour-field stack">
      <legend>Agent colour</legend>
      <div className="row">
        {Object.entries(colors).map(([label, color]) => (
          <Button
            variant="outline"
            size="icon-sm"
            key={label}
            aria-label={label}
            aria-pressed={value === color || value === label}
            className="aria-pressed:border-ring aria-pressed:ring-[3px] aria-pressed:ring-ring/50"
            onClick={() => {
              change(color);
              setCustom(color);
            }}
          >
            <span
              className="block size-3.5 rounded-full"
              style={{ backgroundColor: color }}
            />
          </Button>
        ))}
        <Button
          variant="outline"
          popoverTarget={id}
          onClick={() => setCustom(actual)}
        >
          Custom
        </Button>
      </div>
      <div id={id} popover="auto" className="colour-popover stack">
        <Field label="Choose a colour">
          {(field) => (
            <input
              id={field}
              type="color"
              value={hex.safeParse(custom).success ? custom : actual}
              onChange={(event) => setCustom(event.currentTarget.value)}
            />
          )}
        </Field>
        <Field label="Hex colour">
          {(field) => (
            <Input
              id={field}
              value={custom}
              maxLength={7}
              onChange={(event) => setCustom(event.currentTarget.value)}
            />
          )}
        </Field>
        <Button
          popoverTarget={id}
          popoverTargetAction="hide"
          disabled={!hex.safeParse(custom).success}
          onClick={() => change(custom.toLowerCase())}
        >
          Apply colour
        </Button>
      </div>
    </fieldset>
  );
}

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
      <div className="fields">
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
          <Textarea
            id={id}
            aria-describedby={help}
            maxLength={8000}
            rows={3}
            value={draft.persona}
            placeholder="Describe how this agent should work."
            onChange={(e) => update({ persona: e.currentTarget.value })}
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
      <div className="fields">
        <Choice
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
          label="Account"
          value={current?.id ?? ""}
          options={candidates.map((a) => ({ id: a.id, label: a.label }))}
          change={(id) => choose(candidates.find((a) => a.id === id))}
        />
      </div>
      <ModelFields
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
            <span className="persona">
              {draft.persona || "No custom persona"}
            </span>,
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
