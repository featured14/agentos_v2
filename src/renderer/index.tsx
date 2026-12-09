import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ShellCommand } from "../shared/agent-protocol";
import type { CoreStatus } from "../shared/status";

declare global {
  interface Window {
    core: {
      status(): Promise<CoreStatus>;
      control(command: ShellCommand): Promise<boolean>;
    };
  }
}

function App() {
  const [status, setStatus] = useState<CoreStatus>();
  const [wallMs, setWallMs] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [controlError, setControlError] = useState(false);
  async function control(command: ShellCommand) {
    setControlError(false);
    try {
      setControlError(!(await window.core.control(command)));
    } catch {
      setControlError(true);
    }
  }
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await window.core.status();
        if (live) {
          setStatus(next);
          setUnavailable(false);
        }
      } catch {
        if (live) setUnavailable(true);
      } finally {
        if (live)
          timer = setTimeout(() => {
            void poll();
          }, 500);
      }
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  return (
    <main>
      <h1>AgentOS v2</h1>
      {unavailable && <p role="status">Core status unavailable</p>}
      {status?.storageFailure && <p role="alert">{status.storageFailure}</p>}
      <h2>Modules</h2>
      <ul>
        {status?.modules.map((module) => (
          <li key={module.id}>
            {module.id} {module.version} · {module.health}
          </li>
        ))}
      </ul>
      <h2>Agent processes</h2>
      <label>
        Demo run timeout (ms, optional){" "}
        <input
          type="number"
          min={100}
          max={300000}
          step={1}
          value={wallMs}
          onChange={(event) => setWallMs(event.currentTarget.value)}
        />
      </label>
      {controlError && (
        <p role="alert">The process command could not be completed</p>
      )}
      <ul>
        {status?.agents.map((agent) => (
          <li key={agent.id}>
            {agent.id} · {agent.state} · PID {agent.pid ?? "—"} · {agent.queued}{" "}
            queued{" "}
            <button
              type="button"
              disabled={agent.state === "offline" || agent.state === "stopping"}
              onClick={() =>
                void control({ type: "stopAgent", agentId: agent.id })
              }
            >
              Stop agent
            </button>
            {agent.state === "offline" && agent.pid === null && (
              <button
                type="button"
                onClick={() =>
                  void control({ type: "restartAgent", agentId: agent.id })
                }
              >
                Restart agent
              </button>
            )}
            <button
              type="button"
              disabled={agent.state !== "running"}
              onClick={() =>
                void control({
                  type: "demoRun",
                  agentId: agent.id,
                  wallMs: wallMs === "" ? undefined : Number(wallMs),
                })
              }
            >
              Queue demo run
            </button>
            {agent.lastFailure && <p>{agent.lastFailure}</p>}
            {agent.subagents.length > 0 && (
              <ul>
                {agent.subagents.map((run) => (
                  <li key={run.id}>
                    Subagent · PID {run.pid}{" "}
                    <button
                      type="button"
                      disabled={run.stopping || agent.state !== "running"}
                      onClick={() =>
                        void control({
                          type: "stopSubagent",
                          agentId: agent.id,
                          runId: run.id,
                        })
                      }
                    >
                      {run.stopping ? "Stopping…" : "Stop subagent"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
