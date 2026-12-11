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

export function StatusBadge({ status }: { status: TaskStatus }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1 [&>svg]:size-3",
        status === "done" && "text-success",
        status === "wont_do" && "text-muted-foreground",
      )}
    >
      {statusIcons[status]}
      {statusLabels[status]}
    </Badge>
  );
}
