import { Monitor, Lock } from "lucide-react";
import { colors, runtimes, type Draft } from "../shared/draft";
import { Field, Input, Textarea } from "./ui/controls";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select";
import { Avatar, Notice } from "./ui/feedback";
import type { PickedFolder } from "./access-step";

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
        <Field label="Agent colour">
          {(id) => (
            <Select
              value={draft.color}
              onValueChange={(value) => {
                const color = colors.find((entry) => entry === value);
                if (color) update({ color });
              }}
            >
              <SelectTrigger id={id}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {colors.map((color) => (
                  <SelectItem key={color} value={color}>
                    {color}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
      </div>
      <div className="row avatar-row">
        <Avatar large color={draft.color} />
        <div>
          <strong>Avatar</strong>
          <p className="small muted">
            Placeholder · particle avatars come later
          </p>
        </div>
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

const efforts = ["low", "medium", "high"] as const;
export function RuntimeStep({
  draft,
  update,
}: {
  draft: Draft;
  update: Update;
}) {
  return (
    <div className="stack">
      <Notice icon={<Monitor />}>
        <strong>Local · This Mac</strong>
        <p className="muted">
          This release supports one local chat agent. It does not run agents
          yet.
        </p>
      </Notice>
      <div className="fields">
        <Field label="Runtime">
          {(id) => (
            <Select
              value={draft.runtime}
              onValueChange={(value) => {
                const runtime = value === "codex" ? "codex" : "claude";
                update({ runtime, model: runtimes[runtime].models[0] });
              }}
            >
              <SelectTrigger id={id}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(runtimes).map(([key, { label }]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field label="Account">
          {(id) => (
            <Select disabled>
              <SelectTrigger id={id}>
                <SelectValue placeholder="Account setup coming later" />
              </SelectTrigger>
            </Select>
          )}
        </Field>
      </div>
      <div className="fields">
        <Field label="Model">
          {(id) => (
            <Select
              value={draft.model}
              onValueChange={(model) => update({ model })}
            >
              <SelectTrigger id={id}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {runtimes[draft.runtime].models.map((model) => (
                  <SelectItem key={model} value={model}>
                    {model}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field label="Effort">
          {(id) => (
            <Select
              value={draft.effort}
              onValueChange={(value) => {
                const effort = efforts.find((entry) => entry === value);
                if (effort) update({ effort });
              }}
            >
              <SelectTrigger id={id}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {efforts.map((effort) => (
                  <SelectItem key={effort} value={effort}>
                    {effort[0]?.toUpperCase()}
                    {effort.slice(1)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
      </div>
    </div>
  );
}

export function ReviewStep({
  draft,
  folders,
  blocked,
}: {
  draft: Draft;
  folders: PickedFolder[];
  blocked?: string;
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
            `${runtimes[draft.runtime].label} · ${draft.model} · ${draft.effort} effort`,
          ],
          ["Execution", "This Mac · No account connected"],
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
