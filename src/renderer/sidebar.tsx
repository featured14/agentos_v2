import { useEffect, useRef, useState } from "react";
import {
  Bot,
  ListTodo,
  Brain,
  Settings,
  Monitor,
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
  const hoverSuppressed = useRef(false);
  const leaveTimer = useRef<number | undefined>(undefined);
  const state = pinned ? "pinned" : hover || focus ? "overlay" : "collapsed";
  const expanded = state !== "collapsed";

  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  function toggle() {
    window.clearTimeout(leaveTimer.current);
    // Wait for real movement off the toggle after collapsing.
    hoverSuppressed.current = pinned;
    setPinned(!pinned);
    localStorage.setItem(preference, String(!pinned));
    setFocus(false);
    setHover(false);
  }

  return (
    <div className="nav-dock" data-pinned={pinned}>
      <aside
        className="sidebar"
        data-expanded={expanded}
        aria-label="AgentOS sidebar"
        onPointerEnter={(event) => {
          if (
            pinned ||
            hoverSuppressed.current ||
            event.pointerType !== "mouse"
          )
            return;
          window.clearTimeout(leaveTimer.current);
          setHover(true);
        }}
        onPointerMove={(event) => {
          if (
            pinned ||
            !hoverSuppressed.current ||
            event.pointerType !== "mouse"
          )
            return;
          if (
            event.target instanceof Element &&
            event.target.closest(".sidebar-toggle")
          )
            return;
          hoverSuppressed.current = false;
          window.clearTimeout(leaveTimer.current);
          setHover(true);
        }}
        onPointerLeave={(event) => {
          if (pinned || event.pointerType !== "mouse") return;
          window.clearTimeout(leaveTimer.current);
          leaveTimer.current = window.setTimeout(() => setHover(false), 150);
        }}
        onFocus={(event) => {
          if (!pinned && event.target.matches(":focus-visible")) setFocus(true);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setFocus(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !pinned) {
            window.clearTimeout(leaveTimer.current);
            setFocus(false);
            setHover(false);
          }
        }}
      >
        <div className="brand">
          <IconButton
            className="sidebar-toggle"
            aria-label={pinned ? "Collapse sidebar" : "Expand sidebar"}
            aria-expanded={pinned}
            icon={
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M8 4v16" />
                <g
                  className="sidebar-toggle-arrow"
                  data-direction={pinned ? "left" : "right"}
                >
                  <path d="M12 12h6m-6 0 2.5-2.5M12 12l2.5 2.5" />
                </g>
              </svg>
            }
            onClick={toggle}
          />
          <span className="app-wordmark" aria-label="AgentOS" role="img">
            A
            <span className="brand-rest" aria-hidden="true">
              GENT<span>OS</span>
            </span>
          </span>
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
