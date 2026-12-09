import { useEffect, useState } from "react";
import { ArrowUp, Bot, Plus, TriangleAlert } from "lucide-react";
import { createRoot } from "react-dom/client";
import { runtimes } from "../shared/draft";
import type { ChatAgent, Shell, StartupStatus } from "../shared/shell";
import { SidebarProvider } from "./components/ui/sidebar";
import { AppSidebar } from "./app-sidebar";
import { Splash } from "./splash";
import { Button, IconButton } from "./ui/controls";
import { Avatar, Badge, EmptyState, Notice } from "./ui/feedback";
import { Wizard } from "./wizard";
import "./shadcn.css";
import "./layout.css";

declare global {
  interface Window {
    shell: Shell;
  }
}

function App() {
  const [boot, setBoot] = useState(true);
  const [status, setStatus] = useState<StartupStatus>();
  const [checkError, setCheckError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [limited, setLimited] = useState(false);
  const [agents, setAgents] = useState<ChatAgent[]>([]);
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [screen, setScreen] = useState<"agents" | "wizard" | ChatAgent>(
    "agents",
  );
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!boot) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await window.shell.checks();
        if (!live) return;
        setStatus(next);
        if (
          !next.checks.length ||
          next.checks.some(({ state }) => state === "pending")
        ) {
          timer = setTimeout(() => void poll(), 100);
        } else if (next.checks.every(({ state }) => state !== "fail")) {
          timer = setTimeout(() => {
            setLimited(false);
            setBoot(false);
          }, 750);
        }
      } catch {
        if (live) setCheckError(true);
      }
    }
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [boot, attempt]);

  useEffect(() => {
    if (boot) return;
    let live = true;
    void window.shell.agents().then(
      (entries) => {
        if (live) {
          setAgents(entries);
          setListStatus("ready");
        }
      },
      () => {
        if (live) setListStatus("error");
      },
    );
    return () => {
      live = false;
    };
  }, [boot]);

  async function retry() {
    setStatus(undefined);
    setCheckError(false);
    setListStatus("loading");
    try {
      await window.shell.retry();
      setAttempt((id) => id + 1);
    } catch {
      setCheckError(true);
    }
    setBoot(true);
  }

  if (boot)
    return (
      <Splash
        status={status}
        error={checkError}
        retry={() => void retry()}
        proceed={() => {
          setLimited(true);
          setBoot(false);
        }}
      />
    );

  const agent = typeof screen === "object" ? screen : undefined;
  const adding = screen === "wizard";
  const add = (
    <Button onClick={() => setScreen("wizard")}>
      <Plus />
      Add agent
    </Button>
  );
  const blocked =
    limited || listStatus !== "ready"
      ? "Resolve startup or registry failures before activating."
      : !status?.confirmationAvailable
        ? "Touch ID confirmation is unavailable on this Mac."
        : undefined;
  return (
    <SidebarProvider className="app">
      <AppSidebar
        agents={agents}
        selected={agent?.id}
        limited={limited}
        working={working}
        showAgents={() => setScreen("agents")}
        openAgent={setScreen}
      />
      <main className="work">
        <header className="work-title row spread">
          <div className="stack headline-block">
            <h1>{agent?.name ?? (adding ? "Add agent" : "Agents")}</h1>
            <p className="small muted">
              {agent
                ? `Local chat agent${agent.runtime ? ` · ${runtimes[agent.runtime].label}` : ""}`
                : adding
                  ? "Set up a local chat agent."
                  : "Create and open local chat agents."}
            </p>
          </div>
          {agent && (
            <Badge tone="pass">Active · {agents.length} of 1 agents</Badge>
          )}
        </header>
        {adding ? (
          <Wizard
            blocked={blocked}
            setWorking={setWorking}
            cancel={() => setScreen("agents")}
            activated={(entry) => {
              setAgents((current) => [...current, entry]);
              setScreen(entry);
            }}
          />
        ) : (
          <div className="work-body">
            {(limited || listStatus === "error") && (
              <div className="shell-notice">
                <Notice icon={<TriangleAlert />} tone="warning" alert>
                  <div className="row spread">
                    <p>
                      {listStatus === "error"
                        ? "The agent registry is unavailable."
                        : "Agent activation is unavailable until startup checks pass."}
                    </p>
                    <Button variant="outline" onClick={() => void retry()}>
                      Retry checks
                    </Button>
                  </div>
                </Notice>
              </div>
            )}
            {agent ? (
              <>
                <EmptyState
                  title="No messages yet"
                  icon={<Avatar large color={agent.color} />}
                >
                  Your conversations with {agent.name} will appear here.
                </EmptyState>
                <div className="composer row spread" aria-label="Chat preview">
                  <div>
                    <p className="muted">Message {agent.name}…</p>
                    <p className="caption muted">
                      Chat is not available in this release.
                    </p>
                  </div>
                  <IconButton
                    variant="outline"
                    aria-label="Send message"
                    icon={<ArrowUp />}
                    disabled
                  />
                </div>
              </>
            ) : agents.length > 0 ? (
              <div className="agent-overview stack">
                {agents.map((entry) => (
                  <Button
                    key={entry.id}
                    variant="outline"
                    className="listing-row"
                    onClick={() => setScreen(entry)}
                  >
                    <Avatar color={entry.color} />
                    <span>{entry.name}</span>
                    <Badge tone="pass">Active</Badge>
                  </Button>
                ))}
              </div>
            ) : listStatus === "loading" ? (
              <p className="shell-notice muted" role="status">
                Loading agents…
              </p>
            ) : (
              <EmptyState
                title="No agents yet"
                icon={
                  <span className="glyph">
                    <Bot aria-hidden="true" />
                  </span>
                }
                action={add}
              >
                Add a local chat agent and choose its runtime and workspace
                access.
              </EmptyState>
            )}
          </div>
        )}
      </main>
    </SidebarProvider>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
