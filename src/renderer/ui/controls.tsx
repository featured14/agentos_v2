import { useId, type ComponentProps, type ReactNode } from "react";
import { Button as ShadcnButton } from "../components/ui/button";
import { Label } from "../components/ui/label";

export { Input } from "../components/ui/input";
export { Textarea } from "../components/ui/textarea";
export { Switch } from "../components/ui/switch";

export function Button({
  type = "button",
  ...props
}: ComponentProps<typeof ShadcnButton>) {
  return <ShadcnButton type={type} {...props} />;
}

export function IconButton({
  icon,
  ...props
}: Omit<ComponentProps<typeof Button>, "children"> & {
  "aria-label": string;
  icon: ReactNode;
}) {
  return (
    <Button variant="ghost" size="icon-sm" {...props}>
      {icon}
    </Button>
  );
}

export function Field({
  label,
  help,
  inline,
  children,
}: {
  label: string;
  help?: string;
  /** "cells": label and control are placed directly in the parent grid. */
  inline?: boolean | "cells";
  children: (id: string, describedBy?: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div
      className={
        inline === "cells"
          ? "contents"
          : inline
            ? "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 whitespace-nowrap"
            : "flex min-w-0 flex-1 flex-col gap-2"
      }
    >
      <Label
        htmlFor={id}
        className={inline ? "font-normal text-muted-foreground" : undefined}
      >
        {label}
      </Label>
      {children(id, help ? `${id}-help` : undefined)}
      {help && (
        <p
          id={`${id}-help`}
          className="col-span-full text-[12px] text-muted-foreground"
        >
          {help}
        </p>
      )}
    </div>
  );
}
