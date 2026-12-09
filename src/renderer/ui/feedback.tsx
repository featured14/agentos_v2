import { Bot } from "lucide-react";
import type { ReactNode } from "react";
import type { Draft } from "../../shared/draft";
import {
  Avatar as ShadcnAvatar,
  AvatarFallback,
} from "../components/ui/avatar";
import { Badge as ShadcnBadge } from "../components/ui/badge";

export function Badge({
  children,
  tone = "",
}: {
  children: ReactNode;
  tone?: string;
}) {
  return (
    <ShadcnBadge variant="outline" className={tone}>
      {children}
    </ShadcnBadge>
  );
}

export function Avatar({
  color,
  large,
}: {
  color?: Draft["color"];
  large?: boolean;
}) {
  return (
    <ShadcnAvatar
      size={large ? "lg" : "default"}
      data-color={color}
      style={color?.startsWith("#") ? { color } : undefined}
      aria-hidden="true"
    >
      <AvatarFallback>
        <Bot />
      </AvatarFallback>
    </ShadcnAvatar>
  );
}

export function Notice({
  icon,
  children,
  tone = "",
  alert = false,
}: {
  icon: ReactNode;
  children: ReactNode;
  tone?: string;
  alert?: boolean;
}) {
  return (
    <div className={`row notice ${tone}`} role={alert ? "alert" : undefined}>
      {icon}
      <div>{children}</div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="hero">
      {icon}
      <h2>{title}</h2>
      <p className="muted">{children}</p>
      {action}
    </section>
  );
}
