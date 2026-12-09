import { useEffect, useRef, useState, type PointerEvent } from "react";
import {
  Bot,
  ListTodo,
  Brain,
  Settings,
  Monitor,
  TriangleAlert,
} from "lucide-react";
import { colors } from "../shared/draft";
import type { ChatAgent } from "../shared/shell";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "./components/ui/sidebar";
import "./app-sidebar.css";

const items = [
  ["Tasks", ListTodo],
  ["Memory", Brain],
  ["Settings", Settings],
  ["System", Monitor],
] as const;

export function AppSidebar({
  agents,
  selected,
  limited,
  showAgents,
  showSettings,
  settingsOpen,
  openAgent,
  working,
}: {
  agents: ChatAgent[];
  selected?: string;
  limited: boolean;
  working: boolean;
  showAgents(): void;
  showSettings(): void;
  settingsOpen: boolean;
  openAgent(agent: ChatAgent): void;
}) {
  const { open } = useSidebar();
  // The collapsed rail opens as an overlay while the pointer is on it. An
  // explicit state (instead of CSS :hover) opens it on the first pointer event,
  // closes it after a short grace period and keeps hidden tooltips out of the
  // hit test while the labels are visible.
  const [peek, setPeek] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A collapse click must not reopen the overlay while the panel shrinks under
  // the pointer; the pointer reopens it once it leaves or is on the rail itself.
  const collapsedByClick = useRef(false);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const peeking = peek && !open;

  function showOverlay(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === "touch") return;
    if (collapsedByClick.current) {
      const rail = parseFloat(
        getComputedStyle(event.currentTarget).getPropertyValue(
          "--nav-rail-width",
        ),
      );
      if (event.clientX >= rail) return;
      collapsedByClick.current = false;
    }
    clearTimeout(closeTimer.current);
    if (!open && !peek) setPeek(true);
  }

  function hideOverlay() {
    collapsedByClick.current = false;
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setPeek(false), 150);
  }

  function toggled() {
    collapsedByClick.current = open;
    clearTimeout(closeTimer.current);
    setPeek(false);
  }

  const tip = (children: string) => ({ children, hidden: open || peeking });

  return (
    <Sidebar
      className="app-sidebar"
      collapsible="icon"
      role="complementary"
      aria-label="AgentOS sidebar"
      data-peek={peeking || undefined}
      onPointerEnter={showOverlay}
      onPointerMove={showOverlay}
      onPointerLeave={hideOverlay}
    >
      <SidebarHeader>
        <span className="app-wordmark" aria-label="AgentOS" role="img">
          A
          <span className="sidebar-label" aria-hidden="true">
            GENT<span>OS</span>
          </span>
        </span>
        <SidebarTrigger
          aria-label={open ? "Collapse sidebar" : "Expand sidebar"}
          aria-expanded={open}
          onClick={toggled}
        />
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Primary navigation">
          <SidebarMenu>
            {items.map(([label, Icon]) => (
              <SidebarMenuItem key={label}>
                <SidebarMenuButton
                  type="button"
                  aria-label={
                    label === "Settings" ? label : `${label} · Coming later`
                  }
                  aria-disabled={label !== "Settings" || working}
                  isActive={label === "Settings" && settingsOpen}
                  tooltip={tip(
                    label === "Settings" ? label : `${label} · Later`,
                  )}
                  onClick={
                    label === "Settings" && !working ? showSettings : undefined
                  }
                >
                  <Icon aria-hidden="true" />
                  <span className="sidebar-label">{label}</span>
                  {label !== "Settings" && (
                    <span className="sidebar-label sidebar-later">Later</span>
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </nav>
        <SidebarGroup role="region" aria-label="Agents">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                type="button"
                aria-label="Agents"
                disabled={working}
                tooltip={tip("Agents")}
                onClick={showAgents}
              >
                <Bot aria-hidden="true" />
                <span className="overline sidebar-label">Agents</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          {agents.length === 0 && (
            <p className="caption muted sidebar-label">0 configured</p>
          )}
          <SidebarMenu>
            {agents.map((agent) => (
              <SidebarMenuItem key={agent.id}>
                <SidebarMenuButton
                  type="button"
                  isActive={selected === agent.id}
                  aria-pressed={selected === agent.id}
                  aria-label={`Open ${agent.name}`}
                  disabled={working}
                  tooltip={tip(agent.name)}
                  onClick={() => openAgent(agent)}
                >
                  <span
                    className="sidebar-agent-colour"
                    aria-hidden="true"
                    style={{
                      backgroundColor:
                        agent.color &&
                        (colors[agent.color as keyof typeof colors] ??
                          agent.color),
                    }}
                  />
                  <span className="person sidebar-label">
                    <strong>{agent.name}</strong>
                    <span className="caption muted">Local chat agent</span>
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      {limited && (
        <SidebarFooter className="row warning" aria-label="Limited mode">
          <TriangleAlert />
          <span className="caption sidebar-label">Limited mode</span>
        </SidebarFooter>
      )}
      <SidebarRail type="button" aria-hidden="true" onClick={toggled} />
    </Sidebar>
  );
}
