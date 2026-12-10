import { useCallback, useEffect, useState } from "react";
import { Bot, Plus, TriangleAlert } from "lucide-react";
import { createRoot } from "react-dom/client";
import { connectedAccounts, type RuntimeState } from "../shared/runtimes";
import { RuntimeSettings } from "./runtime-settings";
import type { ChatAgent, Shell, StartupStatus } from "../shared/shell";
import { SidebarInset, SidebarProvider } from "./components/ui/sidebar";
import { ChatLayout } from "./chat-layout";
import { ChatPanel } from "./chat-panel";
import { useChat } from "./use-chat";
import { AppSidebar } from "./app-sidebar";
import { Splash } from "./splash";
import { Button } from "./ui/controls";
import { Avatar, Badge, EmptyState, Notice } from "./ui/feedback";
import { Wizard } from "./wizard";
import { trackHover } from "./lib/track-hover";

declare global {
  interface Window {
    shell: Shell;
  }
}

function App() {
  useEffect(trackHover, []);
  const [boot, setBoot] = useState(true);
  const [status, setStatus] = useState<StartupStatus>();
  const [checkError, setCheckError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [limited, setLimited] = useState(false);
  const [agents, setAgents] = useState<ChatAgent[]>([]);
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [screen, setScreen] = useState<
    "agents" | "settings" | "wizard" | ChatAgent
  >("agents");
  const [working, setWorking] = useState(false);
  const agent = typeof screen === "object" ? screen : undefined;
  const chat = useChat(agent?.id);
  const [smallWindow, setSmallWindow] = useState(
    () => matchMedia("(width < 800px)").matches,
  );
  useEffect(() => {
    const query = matchMedia("(width < 800px)");
    const update = () => setSmallWindow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const openSettings = () => {
    chat.clearUnavailable();
    setScreen("settings");
  };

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

  const [runtimeState, setRuntimeState] = useState<RuntimeState>();
  const loadRuntimes = useCallback(async () => {
    try {
      setRuntimeState(await window.shell.runtimes());
    } catch {
      setRuntimeState(undefined);
    }
  }, []);
  useEffect(() => {
    if (boot) return;
    void loadRuntimes();
    if (screen !== "settings" && !runtimeState?.login?.phase) return;
    const timer = setInterval(
      () => void loadRuntimes(),
      screen === "settings" ? 600 : 2500,
    );
    return () => clearInterval(timer);
  }, [boot, loadRuntimes, screen, runtimeState?.login?.phase]);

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

  const adding = screen === "wizard";
  const readyAccount = connectedAccounts(runtimeState).length > 0;
  const settings = screen === "settings";
  const add = (
    <Button onClick={() => setScreen("wizard")}>
      <Plus /> Add agent
    </Button>
  );
  const blocked =
    limited || listStatus !== "ready"
      ? "Resolve startup or registry failures before activating."
      : !status?.confirmationAvailable
        ? "Touch ID confirmation is unavailable on this Mac."
        : undefined;
  return (
    <SidebarProvider className="h-svh" defaultOpen={!agent || !smallWindow}>
      <AppSidebar
        agents={agents}
        selected={agent?.id}
        limited={limited}
        working={working}
        settingsOpen={settings}
        showSettings={openSettings}
        showAgents={() => setScreen("agents")}
        openAgent={setScreen}
      />
      {agent ? (
        <ChatLayout name={agent.name} showAgents={() => setScreen("agents")}>
          <ChatPanel
            key={agent.id}
            agent={agent}
            chat={chat}
            openSettings={openSettings}
          />
        </ChatLayout>
      ) : (
        <SidebarInset className="min-w-0 overflow-hidden">
          <header className="flex min-h-[70px] shrink-0 flex-wrap items-center justify-between gap-3 border-b px-8 py-3 max-[900px]:px-4">
            <div className="flex min-w-0 flex-col gap-1">
              <h1>{adding ? "Add agent" : settings ? "Settings" : "Agents"}</h1>
              <p className="small muted">
                {adding
                  ? "Set up a local chat agent."
                  : settings
                    ? "Manage this installation."
                    : "Create and open local chat agents."}
              </p>
            </div>
          </header>
          {settings ? (
            <RuntimeSettings
              state={runtimeState}
              load={loadRuntimes}
              exit={() => setScreen("agents")}
            />
          ) : adding ? (
            <Wizard
              blocked={blocked}
              runtimeState={runtimeState}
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
                <div className="m-4">
                  <Notice icon={<TriangleAlert />} tone="warning" alert>
                    <div className="flex flex-wrap items-center justify-between gap-3">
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
              {listStatus === "loading" ? (
                <p className="m-4 text-muted-foreground" role="status">
                  Loading agents…
                </p>
              ) : agents.length > 0 ? (
                <div className="flex w-full max-w-xl flex-col gap-3 p-8">
                  {agents.map((entry) => (
                    <Button
                      key={entry.id}
                      variant="outline"
                      className="h-auto justify-start py-2"
                      onClick={() => setScreen(entry)}
                    >
                      <Avatar color={entry.color} />
                      <span className="flex-1 truncate text-left">
                        {entry.name}
                      </span>
                      <Badge tone="pass">Active</Badge>
                    </Button>
                  ))}
                  {readyAccount && <div>{add}</div>}
                </div>
              ) : (
                <EmptyState
                  title={
                    readyAccount ? "No agents yet" : "Connect a runtime first"
                  }
                  icon={
                    <span className="grid size-13 place-items-center rounded-lg border bg-popover text-primary">
                      <Bot aria-hidden="true" className="size-6" />
                    </span>
                  }
                  action={
                    readyAccount ? (
                      add
                    ) : (
                      <Button onClick={() => setScreen("settings")}>
                        Connect a runtime
                      </Button>
                    )
                  }
                >
                  {readyAccount
                    ? "Add a local chat agent and choose its runtime and workspace access."
                    : "Connect and verify an account in Settings before adding your first agent."}
                </EmptyState>
              )}
            </div>
          )}
        </SidebarInset>
      )}
    </SidebarProvider>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
