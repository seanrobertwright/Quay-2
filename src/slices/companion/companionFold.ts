import { latestPermission, type AttentionItem } from "../attention/attentionQueue.ts";

/**
 * Whether `terminalId` waits on the operator for something the companion shows: a surface of its
 * that asks there (`askingInCompanion` of them), or a permission request, which the Activity view
 * answers. A folded companion's toggle is marked for it.
 */
export function waitsInCompanion(terminalId: string | null, askingInCompanion: number, waiting: readonly AttentionItem[]): boolean {
  if (terminalId === null) return false;
  return askingInCompanion > 0 || latestPermission(waiting, terminalId) !== null;
}

/**
 * Whether the companion is folded, and whether the Praxis Builder unfolded it. The builder needs
 * the companion for its Inspector view, so it unfolds a folded companion while its stage tab is in
 * front and folds it back when the tab goes, unless the operator said otherwise meanwhile.
 */
export interface CompanionFold {
  /** Whether the companion is out of sight. */
  readonly folded: boolean;
  /** Set while the builder unfolded the companion and will fold it back. */
  readonly foldsBack: boolean;
}

/** The fold at launch, from the operator's remembered choice. */
export function startingFold(folded: boolean): CompanionFold {
  return { folded, foldsBack: false };
}

/** The operator's toggle: it folds an unfolded companion and unfolds a folded one. */
export function foldToggled(fold: CompanionFold): CompanionFold {
  return { folded: !fold.folded, foldsBack: false };
}

/** The operator asked for something in the companion, such as its Activity view, so it unfolds. */
export function companionAsked(_fold: CompanionFold): CompanionFold {
  return { folded: false, foldsBack: false };
}

/** The builder's stage tab came in front. */
export function builderCameInFront(fold: CompanionFold): CompanionFold {
  return fold.folded ? { folded: false, foldsBack: true } : fold;
}

/** The builder's stage tab left the front. */
export function builderLeftFront(fold: CompanionFold): CompanionFold {
  return fold.foldsBack ? { folded: true, foldsBack: false } : fold;
}

/** The operator's own choice, which is the one to remember between launches. */
export function foldChoice(fold: CompanionFold): boolean {
  return fold.folded || fold.foldsBack;
}
