import { useId, type ComponentProps, type ReactNode } from "react";
import { Button as ShadcnButton } from "../components/ui/button";
import { Label } from "../components/ui/label";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";

export { Input } from "../components/ui/input";
export { Textarea } from "../components/ui/textarea";
export { NativeSelect as Select } from "../components/ui/native-select";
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
  children,
}: {
  label: string;
  help?: string;
  children: (id: string, describedBy?: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="field">
      <Label htmlFor={id}>{label}</Label>
      {children(id, help ? `${id}-help` : undefined)}
      {help && (
        <p id={`${id}-help`} className="caption muted">
          {help}
        </p>
      )}
    </div>
  );
}

export { RadioGroup };
export function RadioCard({
  value,
  label,
  icon,
  children,
}: {
  value: string;
  label: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Label className="choice" htmlFor={id}>
      <span className="mark">{icon}</span>
      <span className="detail">
        <strong id={`${id}-label`}>{label}</strong>
        <span className="small muted" id={`${id}-detail`}>
          {children}
        </span>
      </span>
      <RadioGroupItem
        value={value}
        id={id}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-detail`}
      />
    </Label>
  );
}
