import { useState } from "react";
import { Check, Share2, X } from "lucide-react";
import type { ShareReview } from "../../shared/memory";
import { Card } from "../components/ui/card";
import { Button } from "../ui/controls";
import { Badge } from "../ui/feedback";
import { reviewShare } from "./api";
import { kindLabel, scopeLabel } from "./format";

const asked: Record<ShareReview["request"], string> = {
  save: "wants to save a shared memory",
  move: "wants to move a private memory to shared",
  copy: "wants to copy a private memory to shared",
};

export function outcome(review: ShareReview, state: ShareReview["state"]) {
  const original = review.request !== "save";
  if (state === "approved")
    return review.original === "retired"
      ? "Approved: every agent can now recall it, and the private original points to it."
      : review.original === "kept"
        ? "Approved: every agent can now recall it. The private original stays, because the agent changed it after asking."
        : "Approved: every agent can now recall it.";
  if (state === "rejected")
    return original
      ? "Rejected: the shared copy was discarded and the private original stays."
      : "Rejected: the shared memory was discarded.";
  return "Withdrawn by the agent before you decided.";
}

/** The user's decision on a share request: its state as last recorded
 *  here, and the action that records one. */
export function useShareDecision(review: ShareReview, decided?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [local, setLocal] = useState<ShareReview["state"]>();
  async function decide(decision: "approve" | "reject") {
    setBusy(true);
    setError(undefined);
    const result = await reviewShare(review, decision);
    setBusy(false);
    if (result.ok) setLocal(result.state);
    else setError(result.message);
    decided?.();
  }
  return { state: local ?? review.state, busy, error, decide };
}

/** Approve and Reject buttons for a pending share request. */
export function ShareDecisionButtons({
  busy,
  decide,
}: Pick<ReturnType<typeof useShareDecision>, "busy" | "decide">) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" disabled={busy} onClick={() => void decide("approve")}>
        <Check /> Approve
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => void decide("reject")}
      >
        <X /> Reject
      </Button>
      <span className="text-xs text-muted-foreground">
        Other agents see it only after you approve.
      </span>
    </div>
  );
}

/** The user's approval card for a memory an agent asked to share. The text
 *  is the agent's and shows as plain text. */
export function ShareReviewCard({
  review,
  decided,
}: {
  review: ShareReview;
  /** Called after a decision is recorded, so the view reloads. */
  decided?: () => void;
}) {
  const { state, busy, error, decide } = useShareDecision(review, decided);
  const scope = scopeLabel(review.scope);
  return (
    <Card
      role="group"
      aria-label={`Share request: ${review.title}`}
      data-review-state={state}
      className="w-full max-w-full gap-2.5 px-4 py-3.5 text-sm"
    >
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Share2 aria-hidden="true" className="size-3.5 text-primary" />
        <span>
          <strong className="font-semibold text-foreground">
            {review.author}
          </strong>{" "}
          {asked[review.request]} ({scope})
        </span>
        <span className="ml-auto">
          {state === "pending" ? (
            <Badge tone="warning">Waiting for approval</Badge>
          ) : (
            <Badge tone={state === "approved" ? "success" : ""}>
              {state === "approved"
                ? "Approved"
                : state === "rejected"
                  ? "Rejected"
                  : "Withdrawn"}
            </Badge>
          )}
        </span>
      </p>
      <div className="flex flex-col gap-1">
        <p className="font-semibold [overflow-wrap:anywhere]">{review.title}</p>
        <p className="font-read whitespace-pre-wrap [overflow-wrap:anywhere]">
          {review.content}
        </p>
        {review.why && (
          <p className="font-read text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
            Why: {review.why}
          </p>
        )}
        {review.tags && (
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            Tags: {review.tags.join(", ")}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {kindLabel(review.kind)}
          {review.replaces &&
            ` · Replaces ${
              review.replaces.by === "user"
                ? "your memory"
                : review.replaces.by === "self"
                  ? `${review.author}'s memory`
                  : "another agent's memory"
            } “${review.replaces.title}” on approval`}
        </p>
      </div>
      {state === "pending" ? (
        <ShareDecisionButtons busy={busy} decide={decide} />
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          {outcome(review, state)}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </Card>
  );
}
