import { Bot } from "lucide-react";
import type { ReactNode } from "react";
import { colors, type Draft } from "../../shared/draft";
import { Alert, AlertDescription } from "../components/ui/alert";
import {
  Avatar as ShadcnAvatar,
  AvatarFallback,
  AvatarImage,
} from "../components/ui/avatar";
import { Badge as ShadcnBadge } from "../components/ui/badge";
import { cn } from "../lib/utils";

const toneText: Record<string, string> = {
  pass: "text-success",
  warning: "text-warning",
  fail: "text-destructive",
  pending: "text-muted-foreground",
};

export function Badge({
  children,
  tone = "",
}: {
  children: ReactNode;
  tone?: string;
}) {
  return (
    <ShadcnBadge
      variant={tone === "success" ? "success" : "outline"}
      className={toneText[tone]}
    >
      {children}
    </ShadcnBadge>
  );
}

export function agentColour(color?: string) {
  return color && (colors[color as keyof typeof colors] ?? color);
}

export function Avatar({
  color,
  large,
  mini,
}: {
  color?: Draft["color"];
  large?: boolean;
  mini?: boolean;
}) {
  return (
    <ShadcnAvatar
      size={large ? "lg" : "default"}
      className={mini ? "size-7" : undefined}
      aria-hidden="true"
    >
      <AvatarFallback
        className="text-primary"
        style={{ color: agentColour(color) }}
      >
        <Bot className={large ? "size-5" : "size-4"} />
      </AvatarFallback>
    </ShadcnAvatar>
  );
}

/** The agent's round avatar: its static image, else its initial on its colour.
 *  Decorative (hidden from assistive tech) unless `alt` is given. */
export function AgentAvatar({
  name,
  color,
  src,
  alt = "",
  className,
}: {
  name: string;
  color?: Draft["color"];
  src?: string;
  alt?: string;
  className?: string;
}) {
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase();
  return (
    <ShadcnAvatar
      className={cn("size-20 text-2xl", className)}
      aria-hidden={!alt}
    >
      {src && <AvatarImage src={src} alt={alt} className="object-cover" />}
      <AvatarFallback
        aria-hidden="true"
        className="text-[length:inherit] font-semibold text-background"
        style={{ backgroundColor: agentColour(color) }}
      >
        {initial ?? <Bot className="size-1/3" />}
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
    <Alert
      role={alert ? "alert" : undefined}
      variant={tone === "fail" ? "destructive" : "default"}
      className={cn(
        tone === "warning" &&
          "text-warning *:data-[slot=alert-description]:text-warning/90",
      )}
    >
      {icon}
      <AlertDescription>
        <div>{children}</div>
      </AlertDescription>
    </Alert>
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
    <section className="m-auto flex max-w-md flex-col items-center px-4 py-8 text-center">
      <div className="mb-5">{icon}</div>
      <h2 className="text-3xl tracking-tight">{title}</h2>
      <p className="mt-2 text-muted-foreground">{children}</p>
      {action && <div className="mt-6">{action}</div>}
    </section>
  );
}
