import type { ReactNode } from "react";
import { Brain, Monitor, Settings, TriangleAlert } from "lucide-react";
import type { ChatAgent } from "../shared/shell";
import logo from "./assets/agentos-64.png";
import logo2x from "./assets/agentos-128.png";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "./components/ui/sidebar";
import { AgentAvatar } from "./ui/feedback";
import { AmbientWave } from "./theme/ambient-wave";
import { showThemeDevSwitcher, ThemeDevSwitcher } from "./theme/dev-switcher";

// System items only: an agent's Tasks open from its page header.
const items = [
  ["Memory", Brain],
  ["Settings", Settings],
  ["System", Monitor],
] as const;

// Hidden in the icon rail; fades in and out with the width transition.
const label =
  "transition-[opacity,visibility] duration-200 ease-linear group-data-[collapsible=icon]:invisible group-data-[collapsible=icon]:opacity-0";

export function AppSidebar({
  agents,
  selected,
  limited,
  showAgents,
  showSettings,
  settingsOpen,
  memoryOpen,
  showMemory,
  openAgent,
  working,
  unread,
  projects,
}: {
  agents: ChatAgent[];
  /** Agents with replies the user has not seen. */
  unread: ReadonlySet<string>;
  selected?: string;
  limited: boolean;
  working: boolean;
  showAgents(): void;
  showSettings(): void;
  settingsOpen: boolean;
  memoryOpen: boolean;
  showMemory(): void;
  openAgent(agent: ChatAgent): void;
  /** The selected agent's project folders, under the agents. */
  projects?: ReactNode;
}) {
  const { open } = useSidebar();

  return (
    <Sidebar
      collapsible="icon"
      role="complementary"
      aria-label="AgentOS sidebar"
    >
      <SidebarHeader className="relative h-22 shrink-0 overflow-hidden p-0">
        <div className="absolute top-2 left-4 flex h-8 items-center gap-2 whitespace-nowrap group-data-[collapsible=icon]:left-3">
          <img
            src={logo}
            srcSet={`${logo2x} 2x`}
            alt="AgentOS"
            className="size-6 shrink-0"
          />
          <span
            aria-hidden="true"
            className={`text-[17px] font-bold tracking-[0.14em] ${label}`}
          >
            AGENT<span className="text-sidebar-primary">OS</span>
          </span>
        </div>
        <SidebarTrigger
          aria-label={open ? "Collapse sidebar" : "Expand sidebar"}
          aria-expanded={open}
          className="absolute top-2 right-2 size-8 transition-[top,background-color] duration-200 ease-linear group-data-[collapsible=icon]:top-12"
        />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <nav aria-label="Primary navigation">
            <SidebarMenu>
              {items.map(([item, Icon]) => {
                const live = item === "Settings" || item === "Memory";
                const enabled = live && !working;
                const open = item === "Settings" ? showSettings : showMemory;
                return (
                  <SidebarMenuItem key={item}>
                    <SidebarMenuButton
                      type="button"
                      aria-label={live ? item : `${item} · Coming later`}
                      aria-disabled={!enabled}
                      className="aria-disabled:pointer-events-auto aria-disabled:hover:bg-transparent aria-disabled:hover:text-inherit aria-disabled:active:bg-transparent aria-disabled:active:text-inherit"
                      isActive={
                        (item === "Settings" && settingsOpen) ||
                        (item === "Memory" && memoryOpen)
                      }
                      tooltip={live ? item : `${item} · Later`}
                      onClick={enabled ? open : undefined}
                    >
                      <Icon aria-hidden="true" />
                      <span className={label}>{item}</span>
                      {!live && (
                        <span
                          className={`ml-auto text-xs text-sidebar-foreground/70 ${label}`}
                        >
                          Later
                        </span>
                      )}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </nav>
        </SidebarGroup>
        <SidebarGroup role="region" aria-label="Agents">
          <SidebarGroupLabel asChild>
            <button
              type="button"
              disabled={working}
              onClick={showAgents}
              className="w-full transition-[margin,opacity,visibility] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground disabled:pointer-events-none group-data-[collapsible=icon]:invisible"
            >
              Agents
            </button>
          </SidebarGroupLabel>
          {agents.length === 0 && (
            <p className={`px-2 text-xs text-sidebar-foreground/70 ${label}`}>
              0 configured
            </p>
          )}
          <SidebarMenu>
            {agents.map((agent) => (
              <SidebarMenuItem key={agent.id}>
                <SidebarMenuButton
                  type="button"
                  isActive={selected === agent.id}
                  aria-pressed={selected === agent.id}
                  aria-label={`Open ${agent.name}`}
                  aria-description={
                    unread.has(agent.id) ? "Unread replies" : undefined
                  }
                  data-unread={unread.has(agent.id) || undefined}
                  disabled={working}
                  tooltip={agent.name}
                  onClick={() => openAgent(agent)}
                >
                  <span className="relative -m-0.5 flex shrink-0">
                    <AgentAvatar
                      name={agent.name}
                      color={agent.color}
                      agent={agent}
                      className="size-5 text-[10px]"
                    />
                    {unread.has(agent.id) && (
                      <span
                        aria-hidden="true"
                        data-unread-dot
                        className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-sidebar bg-success"
                      />
                    )}
                  </span>
                  <span className={label}>{agent.name}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
        {projects}
      </SidebarContent>
      {showThemeDevSwitcher && (
        <SidebarFooter className="px-2 py-1">
          <ThemeDevSwitcher className="w-full justify-start" />
        </SidebarFooter>
      )}
      {limited && (
        <SidebarFooter
          aria-label="Limited mode"
          className="flex-row items-center px-4 text-warning [&>svg]:size-4"
        >
          <TriangleAlert aria-hidden="true" />
          <span className={`text-xs whitespace-nowrap ${label}`}>
            Limited mode
          </span>
        </SidebarFooter>
      )}
      <SidebarRail />
      <AmbientWave />
    </Sidebar>
  );
}
