import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CoreStatus } from "../shared/status";

declare global {
  interface Window {
    core: { status(): Promise<CoreStatus> };
  }
}

function App() {
  const [status, setStatus] = useState<CoreStatus>();
  const [unavailable, setUnavailable] = useState(false);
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
      <h2>Modules</h2>
      <ul>
        {status?.modules.map((module) => (
          <li key={module.id}>
            {module.id} {module.version} · {module.health}
          </li>
        ))}
      </ul>
      <h2>Agent processes</h2>
      <table>
        <thead>
          <tr>
            {[
              "Agent",
              "PID",
              "State",
              "Active",
              "Queued",
              "RSS (MiB)",
              "CPU (%)",
              "Last failure",
            ].map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {status?.agents.map((agent) => (
            <tr key={agent.id}>
              <th scope="row">{agent.id}</th>
              <td>{agent.pid ?? "—"}</td>
              <td>{agent.state}</td>
              <td>
                {agent.active}/{agent.limits.concurrent}
              </td>
              <td>
                {agent.queued}/{agent.limits.queued}
              </td>
              <td>
                {agent.usage?.rssMiB.toFixed(1) ?? "—"} / {agent.limits.rssMiB}
              </td>
              <td>
                {agent.usage?.cpuPercent?.toFixed(0) ?? "—"} /{" "}
                {agent.limits.cpuPercent}
              </td>
              <td>{agent.lastFailure ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
