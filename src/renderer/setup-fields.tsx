import { File, Info, Monitor, UserRound, Lock } from "lucide-react";
import { colors, runtimes, type Draft } from "../shared/draft";
import {
  Field,
  Input,
  RadioCard,
  RadioGroup,
  Select,
  Textarea,
} from "./ui/controls";
import { Avatar, Notice } from "./ui/feedback";
import type { PickedFolder } from "./access-step";

type Update = (patch: Partial<Draft>) => void;
export const presets = { personal: "Personal assistant", blank: "Blank" };

export function PresetStep({
  draft,
  update,
}: {
  draft: Draft;
  update: Update;
}) {
  return (
    <div className="stack">
      <fieldset>
        <legend>Preset</legend>
        <RadioGroup
          className="stack"
          aria-label="Preset"
          value={draft.preset}
          onValueChange={(value) => {
            const preset = value === "personal" ? "personal" : "blank";
            update({
              preset,
              persona:
                preset === "personal"
                  ? "Help with planning, research and everyday work. Be practical and concise."
                  : "",
            });
          }}
        >
          <RadioCard
            value="personal"
            label={presets.personal}
            icon={<UserRound />}
          >
            A starting persona for planning, research and everyday work.
          </RadioCard>
          <RadioCard value="blank" label={presets.blank} icon={<File />}>
            Start with an empty persona and choose each setting yourself.
          </RadioCard>
        </RadioGroup>
      </fieldset>
      <Notice icon={<Info />}>
        Presets never grant accounts, folders or shared memory.
      </Notice>
    </div>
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
        <Field label="Agent colour">
          {(id) => (
            <Select
              id={id}
              value={draft.color}
              onChange={(e) => {
                const color = colors.find(
                  (entry) => entry === e.currentTarget.value,
                );
                if (color) update({ color });
              }}
            >
              {colors.map((color) => (
                <option key={color}>{color}</option>
              ))}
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
              id={id}
              value={draft.runtime}
              onChange={(e) => {
                const runtime =
                  e.currentTarget.value === "codex" ? "codex" : "claude";
                update({ runtime, model: runtimes[runtime].models[0] });
              }}
            >
              {Object.entries(runtimes).map(([key, { label }]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Account">
          {(id) => (
            <Select id={id} disabled>
              <option>Account setup coming later</option>
            </Select>
          )}
        </Field>
      </div>
      <div className="fields">
        <Field label="Model">
          {(id) => (
            <Select
              id={id}
              value={draft.model}
              onChange={(e) => update({ model: e.currentTarget.value })}
            >
              {runtimes[draft.runtime].models.map((model) => (
                <option key={model}>{model}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Effort">
          {(id) => (
            <Select
              id={id}
              value={draft.effort}
              onChange={(e) => {
                const effort = efforts.find(
                  (entry) => entry === e.currentTarget.value,
                );
                if (effort) update({ effort });
              }}
            >
              {efforts.map((effort) => (
                <option key={effort} value={effort}>
                  {effort[0]?.toUpperCase()}
                  {effort.slice(1)}
                </option>
              ))}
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
          ["Preset", presets[draft.preset]],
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
