import { z } from "zod";

export const runtimes = {
  claude: { label: "Claude Code" },
  codex: { label: "Codex" },
} as const;
export const runtimeId = z.enum(["claude", "codex"]);
export type RuntimeId = z.infer<typeof runtimeId>;
export const modelId = z
  .string()
  .max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:[\]/-]*$/);
export const effortId = z
  .string()
  .max(30)
  .regex(/^[a-z][a-z0-9_-]*$/);
export const selection = z.strictObject({
  model: modelId,
  effort: effortId.nullable(),
});
export type Selection = z.infer<typeof selection>;
export const modelInfo = z.strictObject({
  id: modelId,
  label: z.string().min(1).max(120),
  efforts: z.array(effortId).max(20),
  defaultEffort: effortId.nullable(),
});
export type ModelInfo = z.infer<typeof modelInfo>;
const label = z.string().trim().min(1).max(80);
export const accountRecord = z.strictObject({
  id: z.uuid(),
  runtime: runtimeId,
  label,
  identity: z.string().max(254).nullable(),
  plan: z.string().max(80).nullable(),
  status: z.enum(["connected", "needs-sign-in", "error"]),
  checkedAt: z.iso.datetime(),
  models: z.array(modelInfo).max(500),
  modelError: z.boolean(),
  isDefault: z.boolean(),
});
export type Account = z.infer<typeof accountRecord>;
const personalPlans: Record<RuntimeId, ReadonlySet<string>> = {
  claude: new Set(["free", "pro", "max"]),
  codex: new Set(["free", "go", "plus", "pro", "prolite", "promax"]),
};

export function isPersonalAccount({
  runtime,
  plan,
}: Pick<Account, "runtime" | "plan">) {
  return personalPlans[runtime].has(plan?.toLowerCase() ?? "");
}

export type Detection = {
  path: string;
  version?: string;
  source?: "managed";
  target?: string;
  verifiedAt?: string;
} | null;
export type RuntimeState = {
  detection: Record<RuntimeId, Detection>;
  accounts: Account[];
  defaults: Partial<Record<RuntimeId, Selection>>;
  login: {
    runtime: RuntimeId;
    phase: "starting" | "signing-in" | "verifying" | "canceling" | "error";
    needsCode?: boolean;
    error?: string;
  } | null;
  checking: string[];
};
export const runtimeAction = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("detect") }),
  z.strictObject({ type: z.literal("add"), runtime: runtimeId, label }),
  z.strictObject({ type: z.literal("rename"), id: z.uuid(), label }),
  z.strictObject({ type: z.literal("code") }),
  z.strictObject({ type: z.literal("cancel") }),
  z.strictObject({
    type: z.enum([
      "recheck",
      "refresh",
      "default",
      "remove",
      "sign-out",
      "reconnect",
    ]),
    id: z.uuid(),
  }),
  z.strictObject({
    type: z.literal("selection"),
    runtime: runtimeId,
    selection,
  }),
]);
export type RuntimeAction = z.infer<typeof runtimeAction>;

export function connectedAccounts(state?: RuntimeState) {
  return (
    state?.accounts.filter(
      (a) =>
        a.status === "connected" &&
        state.detection[a.runtime]?.version &&
        !state.checking.includes(a.id),
    ) ?? []
  );
}

export function accepts(account: Account, choice: Selection) {
  const model = account.models.find(({ id }) => id === choice.model);
  return (
    !!model &&
    (model.efforts.length
      ? choice.effort !== null && model.efforts.includes(choice.effort)
      : choice.effort === null)
  );
}

export function initialSelection(
  account: Account,
  preferred?: Selection,
): Selection {
  if (preferred && accepts(account, preferred)) return preferred;
  const model = account.models[0];
  return {
    model: model?.id ?? "",
    effort: model?.defaultEffort ?? model?.efforts[0] ?? null,
  };
}

/** Content-free renderer invalidation; credentials and provider output stay in main. */
export type RuntimeChangeReason = "accounts" | "probe" | "detection" | "login";
export type RuntimeAccountsChanged = { reasons: RuntimeChangeReason[] };
