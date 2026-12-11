import type { ReactNode } from "react";
import {
  Ban,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Lightbulb,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Badge } from "../components/ui/badge";
import { cn } from "../lib/utils";
import {
  priorityLabels,
  statusLabels,
  type TaskPriority,
  type TaskStatus,
} from "../../shared/tasks";

/** A labelled select of fixed options (shadcn Select). */
export function Choice<T extends string>({
  label,
  value,
  options,
  change,
  id,
  disabled,
  className,
  hideLabel = true,
}: {
  label: string;
  value: T;
  options: readonly { value: NoInfer<T>; label: string }[];
  change(value: NoInfer<T>): void;
  id?: string;
  disabled?: boolean;
  className?: string;
  hideLabel?: boolean;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => change(next as T)}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        size="sm"
        aria-label={hideLabel ? label : undefined}
        className={cn("min-w-0", className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export const statusIcons: Record<TaskStatus, ReactNode> = {
  idea: <Lightbulb aria-hidden="true" />,
  todo: <CircleDashed aria-hidden="true" />,
  in_progress: <CircleDot aria-hidden="true" />,
  done: <CircleCheck aria-hidden="true" />,
  wont_do: <Ban aria-hidden="true" />,
};

export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        priority === "high" && "border-warning/60 text-warning",
        priority === "low" && "text-muted-foreground",
      )}
    >
      {priorityLabels[priority]}
      <span className="sr-only"> priority</span>
    </Badge>
  );
}

/** Each status's colour (theme tokens in shadcn.css), as full class names
 *  so Tailwind finds them. */
export const statusTone: Record<
  TaskStatus,
  { text: string; badge: string; lane: string }
> = {
  idea: {
    text: "text-status-idea",
    badge: "border-status-idea/45 bg-status-idea/12 text-status-idea",
    lane: "border-t-status-idea",
  },
  todo: {
    text: "text-status-todo",
    badge: "border-status-todo/45 bg-status-todo/12 text-status-todo",
    lane: "border-t-status-todo",
  },
  in_progress: {
    text: "text-status-in-progress",
    badge:
      "border-status-in-progress/45 bg-status-in-progress/12 text-status-in-progress",
    lane: "border-t-status-in-progress",
  },
  done: {
    text: "text-status-done",
    badge: "border-status-done/45 bg-status-done/12 text-status-done",
    lane: "border-t-status-done",
  },
  wont_do: {
    text: "text-status-wont-do",
    badge: "border-status-wont-do/45 bg-status-wont-do/12 text-status-wont-do",
    lane: "border-t-status-wont-do",
  },
};

export function StatusBadge({ status }: { status: TaskStatus }) {
  return (
    <Badge
      variant="outline"
      data-status={status}
      className={cn("gap-1 [&>svg]:size-3", statusTone[status].badge)}
    >
      {statusIcons[status]}
      {statusLabels[status]}
    </Badge>
  );
}

/** A status select whose options read as the coloured status labels. */
export function StatusChoice({
  value,
  options,
  change,
  disabled,
}: {
  value: TaskStatus;
  options: readonly TaskStatus[];
  change(value: TaskStatus): void;
  disabled?: boolean;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => change(next as TaskStatus)}
      disabled={disabled}
    >
      <SelectTrigger size="sm" aria-label="Status" className="min-w-0">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            <span
              className={cn(
                "flex items-center gap-1.5 [&>svg]:size-3.5",
                statusTone[option].text,
                // The item's own icon colour rule would grey the icon.
                "[&>svg]:!text-current",
              )}
            >
              {statusIcons[option]}
              {statusLabels[option]}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
