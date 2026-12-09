import { command, type ProcessOptions } from "./process";

export async function browserCode(
  opts: ProcessOptions,
  executable = "/usr/bin/osascript",
) {
  const result = await command(
    executable,
    [
      "-e",
      'text returned of (display dialog "Paste the Claude browser verification code." default answer "" with hidden answer buttons {"Cancel", "Submit"} default button "Submit" cancel button "Cancel")',
    ],
    opts,
  );
  const code = result.output.trim();
  return result.code === 0 && /^[\w.%+/#=:-]{4,4096}$/.test(code) ? code : null;
}
