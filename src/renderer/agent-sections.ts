import { name, type Draft } from "../shared/draft";

/* The sections of the add and edit agent dialog, in order. New agents walk
   through them as wizard steps; editing opens them freely, like tabs. */
export const sections = [
  "Identity",
  "Avatar",
  "Runtime",
  "Access",
  "Review",
] as const;

/** What keeps a section from being saved, or "" when it is ready. */
export function sectionError(
  section: number,
  draft: Pick<Draft, "name" | "persona">,
  bindingReady: boolean,
): string {
  if (sections[section] === "Identity") {
    if (!name.safeParse(draft.name).success)
      return "Enter a name for your agent.";
    if (draft.persona.length > 8000)
      return "Shorten the persona to 8,000 characters or fewer.";
  }
  if (sections[section] === "Runtime" && !bindingReady)
    return "Choose a connected account and a supported model and effort.";
  return "";
}

/** The first section that keeps the agent from being saved, or -1. */
export function firstInvalidSection(
  draft: Pick<Draft, "name" | "persona">,
  bindingReady: boolean,
): number {
  return sections.findIndex(
    (_, section) => sectionError(section, draft, bindingReady) !== "",
  );
}
