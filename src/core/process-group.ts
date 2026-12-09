export function signalGroup(group: number, signal: NodeJS.Signals): boolean {
  if (!Number.isSafeInteger(group) || group <= 1)
    throw new Error("Invalid process group");
  try {
    process.kill(-group, signal);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH")
      return false;
    throw error;
  }
}
