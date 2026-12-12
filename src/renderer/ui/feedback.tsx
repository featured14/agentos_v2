import { Bot } from "lucide-react";
import type { ReactNode } from "react";
import { colors, type Draft } from "../../shared/draft";
import type { ChatAgent } from "../../shared/shell";
import { useAgentAvatar } from "../avatar-asset";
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

/** The agent's round avatar: its static image, else its initial (or, with
 *  `icon`, a robot) on its colour. With `agent`, the saved image loads on its
 *  own and follows later saves. Decorative (hidden from assistive tech) unless
 *  `alt` is given. */
export function AgentAvatar({
  name,
  color,
  src,
  agent,
  icon,
  alt = "",
  className,
}: {
  name: string;
  color?: Draft["color"];
  src?: string;
  agent?: Pick<ChatAgent, "id" | "staticAvatar">;
  icon?: boolean;
  alt?: string;
  className?: string;
}) {
  const saved = useAgentAvatar(src ? undefined : agent);
  const image = src ?? saved;
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase();
  return (
    <ShadcnAvatar
      className={cn("size-20 text-2xl", className)}
      aria-hidden={!alt}
    >
      {image && <AvatarImage src={image} alt={alt} className="object-cover" />}
      {icon ? (
        <AvatarFallback
          aria-hidden="true"
          className="text-primary"
          style={{ color: agentColour(color) }}
        >
          <Bot className="size-1/2" />
        </AvatarFallback>
      ) : (
        <AvatarFallback
          aria-hidden="true"
          className="text-[length:inherit] font-semibold text-background"
          style={{ backgroundColor: agentColour(color) }}
        >
          {initial ?? <Bot className="size-1/3" />}
        </AvatarFallback>
      )}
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

export { Progress } from "../components/ui/progress";
