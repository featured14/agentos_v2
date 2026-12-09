import { useState } from "react";
import {
  Bot,
  ListTodo,
  Brain,
  Settings,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  TriangleAlert,
} from "lucide-react";
import type { ChatAgent } from "../shared/shell";
import { Button, IconButton } from "./ui/controls";
import { Avatar } from "./ui/feedback";

const items = [
  ["Agents", Bot],
  ["Tasks", ListTodo],
  ["Memory", Brain],
  ["Settings", Settings],
  ["System", Monitor],
] as const;
const preference = "agentos.sidebar.expanded";

export function Sidebar({
  agents,
  selected,
  limited,
  showAgents,
  openAgent,
  working,
}: {
  agents: ChatAgent[];
  selected?: string;
  limited: boolean;
  working: boolean;
  showAgents(): void;
  openAgent(agent: ChatAgent): void;
}) {
  const [pinned, setPinned] = useState(
    () => localStorage.getItem(preference) !== "false",
  );
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const expanded = pinned || hover || focus;

  function toggle() {
    setPinned(!pinned);
    localStorage.setItem(preference, String(!pinned));
    if (pinned) {
      setFocus(false);
      setHover(false);
    }
  }

  return (
    <div className="nav-dock" data-pinned={pinned}>
      <aside
        className="sidebar"
        data-expanded={expanded}
        aria-label="AgentOS sidebar"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setHover(true);
        }}
        onPointerLeave={() => setHover(false)}
        onFocus={(event) => {
          if (event.target.matches(":focus-visible")) setFocus(true);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setFocus(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !pinned) {
            setFocus(false);
            setHover(false);
          }
        }}
      >
        <div className="brand">
          <span className="app-wordmark" aria-label="AgentOS" role="img">
            A
            <span className="brand-rest" aria-hidden="true">
              GENT<span>OS</span>
            </span>
          </span>
          <IconButton
            aria-label={pinned ? "Collapse sidebar" : "Expand sidebar"}
            aria-expanded={expanded}
            icon={pinned ? <PanelLeftClose /> : <PanelLeftOpen />}
            onClick={toggle}
          />
        </div>
        <nav className="nav" aria-label="Primary navigation">
          {items.map(([label, Icon], i) => (
            <Button
              key={label}
              variant="ghost"
              className="nav-btn"
              aria-label={i ? `${label} · Coming later` : label}
              aria-current={i ? undefined : "page"}
              disabled={i !== 0 || working}
              onClick={showAgents}
            >
              <Icon aria-hidden="true" />
              <span className="nav-label">{label}</span>
              {i !== 0 && <span className="later">Later</span>}
            </Button>
          ))}
        </nav>
        <section className="agent-list" aria-label="Chat agents">
          <p className="overline agent-title">Chat agents</p>
          {agents.length === 0 && (
            <p className="caption muted agent-count">0 configured</p>
          )}
          {agents.map((agent) => (
            <Button
              key={agent.id}
              variant="ghost"
              className="agent-card"
              aria-pressed={selected === agent.id}
              aria-label={`Open ${agent.name}`}
              disabled={working}
              onClick={() => openAgent(agent)}
            >
              <Avatar color={agent.color} />
              <span className="person">
                <strong>{agent.name}</strong>
                <span className="caption muted">Local chat agent</span>
              </span>
            </Button>
          ))}
        </section>
        {limited && (
          <div className="row side-status warning" aria-label="Limited mode">
            <TriangleAlert />
            <span className="caption">Limited mode</span>
          </div>
        )}
      </aside>
    </div>
  );
}
