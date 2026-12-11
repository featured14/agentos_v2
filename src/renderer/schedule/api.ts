import { useEffect, useRef, useState } from "react";
import type {
  ScheduleChanged,
  ScheduleRequest,
  ScheduleResponse,
  SchedulerState,
} from "../../shared/schedule";

/** A request the scheduler could not answer (it is restarting or down). */
export class SchedulerUnavailable extends Error {}

/** Runs a Schedule request; rejects with a message to show. */
export async function schedule<R extends ScheduleRequest>(
  request: R,
): Promise<ScheduleResponse[R["kind"]]> {
  const result = await window.shell.schedule(request);
  if (!result.ok)
    throw result.unavailable
      ? new SchedulerUnavailable(result.error)
      : new Error(result.error);
  return result.value as ScheduleResponse[R["kind"]];
}

/** Calls `listener` when the agent's schedule changes, or the scheduler
 *  process changes state. */
export function useScheduleChanged(
  agentId: string,
  listener: (change: ScheduleChanged) => void,
) {
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(
    () =>
      window.shell.onScheduleChanged((change) => {
        if (change.agentId === null || change.agentId === agentId)
          latest.current(change);
      }),
    [agentId],
  );
}

/** The scheduler process's state, kept current. */
export function useSchedulerState() {
  const [state, setState] = useState<SchedulerState["state"]>();
  useEffect(() => {
    let live = true;
    void schedule({ kind: "status" }).then(
      (value) => {
        if (live) setState(value.state);
      },
      () => undefined,
    );
    const stop = window.shell.onScheduleChanged((change) => {
      if (change.state) setState(change.state);
    });
    return () => {
      live = false;
      stop();
    };
  }, []);
  return state;
}
