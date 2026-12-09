import { z } from "zod";
import { effortId, modelId, type ModelInfo } from "../shared/runtimes";

const displayName = z.string().trim().min(1).max(120);
const effortList = z.array(effortId).max(20);
const claudeResponse = z.object({
  type: z.literal("control_response"),
  response: z.object({
    subtype: z.literal("success"),
    request_id: z.literal("models"),
    response: z.object({
      models: z
        .array(
          z.object({
            value: modelId,
            displayName,
            supportedEffortLevels: effortList.optional(),
            supportsEffort: z.boolean().optional(),
          }),
        )
        .max(500),
      account: z
        .object({
          email: z.string().email().max(254).nullish(),
          subscriptionType: z
            .string()
            .regex(/^[\w -]{1,80}$/)
            .optional(),
        })
        .optional(),
    }),
  }),
});

export function claudeCatalog(value: unknown) {
  const { models, account } = claudeResponse.parse(value).response.response;
  return {
    models: models.map(
      ({
        value,
        displayName,
        supportedEffortLevels,
        supportsEffort,
      }): ModelInfo => {
        const efforts =
          supportsEffort === false ? [] : (supportedEffortLevels ?? []);
        return {
          id: value,
          label: displayName,
          efforts,
          defaultEffort: efforts.includes("medium")
            ? "medium"
            : (efforts[0] ?? null),
        };
      },
    ),
    identity: account?.email ?? null,
    plan: account?.subscriptionType ?? null,
  };
}

const codexPage = z.object({
  nextCursor: z.string().max(2000).nullable(),
  data: z
    .array(
      z.object({
        model: modelId,
        displayName,
        hidden: z.boolean(),
        isDefault: z.boolean(),
        supportedReasoningEfforts: z
          .array(z.object({ reasoningEffort: effortId }))
          .max(20),
        defaultReasoningEffort: effortId,
      }),
    )
    .max(500),
});
export function codexCatalog(value: unknown) {
  const { data, nextCursor } = codexPage.parse(value);
  return {
    nextCursor,
    models: data
      .filter((m) => !m.hidden)
      .map((m) => ({
        id: m.model,
        label: m.displayName,
        efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
        defaultEffort: m.supportedReasoningEfforts.some(
          (e) => e.reasoningEffort === m.defaultReasoningEffort,
        )
          ? m.defaultReasoningEffort
          : (m.supportedReasoningEfforts[0]?.reasoningEffort ?? null),
        isDefault: m.isDefault,
      })),
  };
}

export function jsonLines(handle: (message: Record<string, unknown>) => void) {
  let buffer = "";
  return (chunk: string) => {
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      if (value && typeof value === "object" && !Array.isArray(value))
        handle(value as Record<string, unknown>);
    }
  };
}
