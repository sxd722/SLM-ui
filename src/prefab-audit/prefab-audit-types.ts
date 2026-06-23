/**
 * Types for the prefab/template orthogonality audit.
 *
 * The audit merges registry-base + registry-additions, computes pairwise
 * overlap between prefabs (keyword Jaccard, example char-n-gram similarity, tag
 * overlap, slot overlap), flags high-risk overlaps (same domain+task with high
 * keyword/example overlap, generic-vs-specialized bleed, ambiguous same-slots),
 * and derives coverage health (prefab counts by domain/task/uiIntent, generic
 * ratio, contentContract coverage, confirmation coverage for risky prefabs).
 */

export interface PrefabAuditInput {
  prefabId: string;
  intentId: string;
  title: string;
  description: string;
  keywords: string[];
  examples: string[];
  domainTags: string[];
  taskTags: string[];
  uiIntentTags: string[];
  dataNeeds: string[];
  requiredSlots: string[];
  optionalSlots: string[];
  riskLevel: string;
  contentContract?: unknown;
  /** True when the prefab declares an explicit confirmation gate (e.g. a
   * renderConfig.requiresConfirmation flag). Distinct from contentContract
   * presence — a prefab can have a content contract but still execute without
   * asking the user. */
  requiresConfirmation?: boolean;
}

export interface PrefabOverlap {
  a: string;
  b: string;
  keywordJaccard: number;
  exampleSimilarity: number;
  tagOverlap: number;
  slotOverlap: number;
  sameDomain: boolean;
  sameTask: boolean;
  /** 0-1 composite severity; high values surface in top overlaps. */
  severity: number;
}

export type OverlapRiskKind =
  | 'same_domain_task_overlap'
  | 'generic_specialized_bleed'
  | 'same_slots_ambiguous_boundary'
  | 'none';

export interface OverlapRiskFlag {
  prefabA: string;
  prefabB: string;
  kind: OverlapRiskKind;
  severity: number;
  evidence: string[];
}

export interface PrefabCoverageHealth {
  prefabCount: number;
  byDomain: Record<string, number>;
  byTask: Record<string, number>;
  byUiIntent: Record<string, number>;
  genericRatio: number;
  contentContractCoverageRatio: number;
  /** High/medium-risk prefabs that declare NO contentContract — these lack a
   * bounded data flow. This is a data-flow concern, NOT a confirmation audit. */
  riskWithoutContentContract: string[];
  /** High-risk prefabs that do NOT set requiresConfirmation — a genuine safety
   * gap (destructive/payment actions that run without an explicit user gate). */
  highRiskWithoutConfirmation: string[];
  missingContentContract: string[];
}

export interface PrefabAuditReport {
  version: 'prefab-audit.0.1';
  generatedAt: string;
  prefabCount: number;
  overlaps: PrefabOverlap[];
  topOverlaps: PrefabOverlap[];
  riskFlags: OverlapRiskFlag[];
  coverageHealth: PrefabCoverageHealth;
  /** 0-100 overview score: higher = healthier (less overlap, fewer risks). */
  overviewScore: number;
  suggestedMerges: Array<{ prefabs: string[]; reason: string }>;
  suggestedSplits: Array<{ prefabId: string; reason: string }>;
}
