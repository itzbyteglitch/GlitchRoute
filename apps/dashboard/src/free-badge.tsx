import { Badge } from "./ui";

/** Never calls an unknown price "free"; the wording matches what the metadata actually proves. */
export function FreeBadge({
  model,
}: {
  model: { freeTier: boolean | null; freeConfidence: string };
}) {
  if (model.freeTier === true) {
    return (
      <Badge tone="good">
        {model.freeConfidence === "provider"
          ? "free (provider)"
          : model.freeConfidence === "manual"
            ? "free (manual)"
            : "free"}
      </Badge>
    );
  }
  if (model.freeTier === false) return <Badge>paid</Badge>;
  if (model.freeConfidence === "inferred") return <Badge tone="warn">possibly free</Badge>;
  return <Badge tone="warn">unknown price</Badge>;
}
