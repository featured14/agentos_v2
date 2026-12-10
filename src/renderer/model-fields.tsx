import { type ModelInfo, type Selection } from "../shared/runtimes";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select";
import { Field } from "./ui/controls";

export function Choice({
  label,
  value,
  options,
  change,
  disabled,
  inline,
}: {
  label: string;
  value: string;
  options: { id: string; label: string }[];
  change(value: string): void;
  disabled?: boolean;
  inline?: boolean | "cells";
}) {
  return (
    <Field label={label} inline={inline}>
      {(id) => (
        <Select
          value={value}
          onValueChange={change}
          disabled={disabled || !options.length}
        >
          <SelectTrigger
            id={id}
            size={inline ? "sm" : undefined}
            className={
              inline === "cells"
                ? "w-full min-w-0"
                : inline
                  ? "min-w-0 w-full gap-1 px-2 text-xs"
                  : undefined
            }
          >
            <SelectValue placeholder="Unavailable" />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem
                key={option.id}
                value={option.id}
                className={inline === true ? "text-xs" : undefined}
              >
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </Field>
  );
}

export function ModelFields({
  models,
  choice,
  change,
  prefix = "",
  disabled,
  inline,
}: {
  models: ModelInfo[];
  choice: Selection;
  change(next: Selection): void;
  prefix?: string;
  disabled?: boolean;
  inline?: boolean | "cells";
}) {
  const efforts = models.find(({ id }) => id === choice.model)?.efforts ?? [];
  return (
    <div
      className={
        inline === "cells"
          ? "contents"
          : inline
            ? "grid grid-cols-2 gap-3"
            : "flex items-start gap-4"
      }
    >
      <Choice
        label={prefix + "Model"}
        value={choice.model}
        options={models}
        disabled={disabled}
        inline={inline}
        change={(id) => {
          const model = models.find((m) => m.id === id);
          if (model)
            change({
              model: id,
              effort: model.defaultEffort ?? model.efforts[0] ?? null,
            });
        }}
      />
      <Choice
        label={prefix + "Effort"}
        value={choice.effort ?? ""}
        options={efforts.map((id) => ({
          id,
          label: id.length ? id[0]?.toUpperCase() + id.slice(1) : id,
        }))}
        disabled={disabled}
        inline={inline}
        change={(effort) => change({ ...choice, effort })}
      />
    </div>
  );
}
