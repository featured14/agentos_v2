import { expect, it } from "vitest";
import { groupCleanup } from "../src/agent/serve";

/** A host group: the title CLI keeps its helper until it exits, then the
 *  helper is an orphan. Each sweep scans first, then acts on that scan. */
function world() {
  const state = { titleRunning: true, helperAlive: true };
  const gates: (() => void)[] = [];
  const scans: boolean[] = [];
  const sweepOnce = async () => {
    const orphan = state.helperAlive && !state.titleRunning;
    scans.push(orphan);
    await new Promise<void>((done) => gates.push(done));
    if (orphan) state.helperAlive = false;
  };
  const release = async () => {
    while (!gates.length) await new Promise((done) => setTimeout(done, 1));
    gates.shift()!();
  };
  return { state, scans, sweepOnce, release };
}

it("sweeps again when a title ends during a turn's sweep", async () => {
  const w = world();
  const cleanup = groupCleanup(w.sweepOnce);
  cleanup.turnStarted();
  const turnDone = cleanup.turnEnded();
  // The turn's scan sees the title still running with its helper.
  await new Promise((done) => setTimeout(done, 1));
  expect(w.scans).toEqual([false]);
  // The title exits before that scan's result is acted on.
  w.state.titleRunning = false;
  await cleanup.titleEnded();
  await w.release();
  await w.release();
  await turnDone;
  expect(w.scans).toEqual([false, true]);
  expect(w.state.helperAlive).toBe(false);
});

it("sweeps after a title with no turn running, and a turn waits for it", async () => {
  const w = world();
  const cleanup = groupCleanup(w.sweepOnce);
  w.state.titleRunning = false;
  const titleDone = cleanup.titleEnded();
  let turnReady = false;
  void cleanup.ready().then(() => (turnReady = true));
  await new Promise((done) => setTimeout(done, 5));
  expect(turnReady).toBe(false);
  await w.release();
  await titleDone;
  await new Promise((done) => setTimeout(done, 1));
  expect(turnReady).toBe(true);
  expect(w.state.helperAlive).toBe(false);
});

it("leaves a title's leftovers to the running turn's cleanup", async () => {
  const w = world();
  const cleanup = groupCleanup(w.sweepOnce);
  cleanup.turnStarted();
  w.state.titleRunning = false;
  await cleanup.titleEnded();
  expect(w.scans).toEqual([]);
  const turnDone = cleanup.turnEnded();
  await w.release();
  await turnDone;
  expect(w.scans).toEqual([true]);
  expect(w.state.helperAlive).toBe(false);
});

it("holds a title queued during a turn's cleanup until the repeat sweep is done", async () => {
  const w = world();
  const cleanup = groupCleanup(w.sweepOnce);
  cleanup.turnStarted();
  const turnDone = cleanup.turnEnded();
  await new Promise((done) => setTimeout(done, 1));
  w.state.titleRunning = false;
  await cleanup.titleEnded();
  // A new title asks to start while the first sweep is still running.
  let titleReady = false;
  void cleanup.ready().then(() => (titleReady = true));
  await w.release();
  await new Promise((done) => setTimeout(done, 5));
  expect(titleReady).toBe(false);
  await w.release();
  await turnDone;
  await new Promise((done) => setTimeout(done, 1));
  expect(titleReady).toBe(true);
  expect(w.scans).toEqual([false, true]);
});
