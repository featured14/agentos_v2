import { useState, type MouseEvent } from "react";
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
  const [leavingAfterCollapse, setLeavingAfterCollapse] = useState(false);

  function releaseHoverOnCollapse(event: MouseEvent<HTMLButtonElement>) {
    if (open && event.detail > 0) setLeavingAfterCollapse(true);
  }

  return (
    <Sidebar
      className="app-sidebar"
      collapsible="icon"
      role="complementary"
      aria-label="AgentOS sidebar"
      data-collapse-click={leavingAfterCollapse || undefined}
      onPointerLeave={() => setLeavingAfterCollapse(false)}
      onPointerMove={
        leavingAfterCollapse ? () => setLeavingAfterCollapse(false) : undefined
      }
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
          onClick={releaseHoverOnCollapse}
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
                  tooltip={label === "Settings" ? label : `${label} · Later`}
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
                tooltip="Agents"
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
                  tooltip={agent.name}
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
      <SidebarRail
        type="button"
        aria-hidden="true"
        onClick={releaseHoverOnCollapse}
      />
    </Sidebar>
  );
}
