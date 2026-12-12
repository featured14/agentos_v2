import { Fragment, memo, type ReactNode } from "react";
import {
  Bell,
  Brain,
  Gauge,
  Monitor,
  Settings,
  TriangleAlert,
} from "lucide-react";
import { attentionLabel } from "./chat-attention";
import type { UsageAccount } from "../shared/usage";
import type { UsageState } from "./usage/data";
import { SidebarUsage } from "./usage/sidebar-usage";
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

// System items only: an agent's Tasks open from its page header.
const items = [
  ["Control Center", Gauge],
  ["Memory", Brain],
  ["Settings", Settings],
  ["System", Monitor],
] as const;

// Hidden in the icon rail; fades in and out with the width transition.
const label =
  "transition-[opacity,visibility] duration-200 ease-linear group-data-[collapsible=icon]:invisible group-data-[collapsible=icon]:opacity-0";

export const AppSidebar = memo(function AppSidebar({
  agents,
  selected,
  limited,
  showAgents,
  showControlCenter,
  controlCenterOpen,
  accounts,
  usage,
  showSettings,
  settingsOpen,
  memoryOpen,
  showMemory,
  openAgent,
  working,
  unread,
  attention,
  notificationsOpen,
  notificationCount,
  showNotifications,
  systemOpen,
  showSystem,
  showUsage,
  projects,
}: {
  agents: ChatAgent[];
  /** Agents with replies the user has not seen. */
  unread: ReadonlySet<string>;
  attention?: ReadonlySet<string>;
  notificationsOpen: boolean;
  notificationCount: number;
  showNotifications(): void;
  systemOpen: boolean;
  showSystem(): void;
  showUsage(): void;
  selected?: string;
  limited: boolean;
  working: boolean;
  showAgents(): void;
  showControlCenter(): void;
  controlCenterOpen: boolean;
  accounts: UsageAccount[];
  usage: UsageState;
  showSettings(): void;
  settingsOpen: boolean;
  memoryOpen: boolean;
  showMemory(): void;
  openAgent(agent: ChatAgent): void;
  /** The selected agent's project folders, under the agents. */
  projects?: ReactNode;
}) {
  const { open } = useSidebar();
  const notificationsLabel = notificationCount
    ? `Notifications, ${notificationCount} unread`
    : "Notifications";
  const navigation = {
    "Control Center": { open: showControlCenter, active: controlCenterOpen },
    Memory: { open: showMemory, active: memoryOpen },
    Settings: { open: showSettings, active: settingsOpen },
    System: { open: showSystem, active: systemOpen },
  };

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
                const target = navigation[item];
                return (
                  <Fragment key={item}>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        type="button"
                        aria-label={item}
                        disabled={working}
                        isActive={target.active}
                        tooltip={item}
                        onClick={target.open}
                      >
                        <Icon aria-hidden="true" />
                        <span className={label}>{item}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                    {item === "Control Center" && (
                      <SidebarMenuItem>
                        <SidebarMenuButton
                          type="button"
                          aria-label={notificationsLabel}
                          disabled={working}
                          isActive={notificationsOpen}
                          tooltip={notificationsLabel}
                          onClick={showNotifications}
                        >
                          <Bell aria-hidden="true" />
                          <span className={label}>Notifications</span>
                          {notificationCount > 0 && (
                            <span
                              aria-hidden="true"
                              className="ml-auto rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:top-0 group-data-[collapsible=icon]:right-0 group-data-[collapsible=icon]:px-0.5 group-data-[collapsible=icon]:text-[9px]"
                            >
                              {notificationCount > 99
                                ? "99+"
                                : notificationCount}
                            </span>
                          )}
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )}
                  </Fragment>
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
            {agents.map((agent) => {
              const pending = attention?.has(agent.id) ?? false;
              const hasUnread = unread.has(agent.id);
              const status = [
                hasUnread && "Unread replies",
                pending && attentionLabel,
              ]
                .filter(Boolean)
                .join(", ");
              return (
                <SidebarMenuItem key={agent.id}>
                  <SidebarMenuButton
                    type="button"
                    isActive={selected === agent.id}
                    aria-pressed={selected === agent.id}
                    aria-label={[`Open ${agent.name}`, status]
                      .filter(Boolean)
                      .join(", ")}
                    data-attention={pending || undefined}
                    data-unread={unread.has(agent.id) || undefined}
                    disabled={working}
                    tooltip={[agent.name, status].filter(Boolean).join(" · ")}
                    onClick={() => openAgent(agent)}
                  >
                    <span className="relative -m-0.5 flex shrink-0">
                      <AgentAvatar
                        name={agent.name}
                        color={agent.color}
                        agent={agent}
                        className="size-5 text-[10px]"
                      />
                      {(hasUnread || pending) && (
                        <span
                          aria-hidden="true"
                          data-unread-dot={hasUnread || undefined}
                          data-attention-dot={pending || undefined}
                          className={`absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-sidebar ${pending ? "bg-warning" : "bg-success"}`}
                        />
                      )}
                    </span>
                    <span className={label}>{agent.name}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
        {projects}
      </SidebarContent>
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
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarUsage
              accounts={accounts}
              usage={usage}
              navigate={showUsage}
              expanded={open}
            />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
      <AmbientWave />
    </Sidebar>
  );
});
