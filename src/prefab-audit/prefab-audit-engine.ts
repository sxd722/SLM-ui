import type {
  PrefabAuditInput,
  PrefabAuditReport,
  PrefabCoverageHealth,
  PrefabOverlap,
  OverlapRiskFlag,
  OverlapRiskKind
} from './prefab-audit-types';

/**
 * Merge registry-base.json and registry-additions.json into the flat audit
 * input shape. Duplicated prefabIds across files are de-duplicated (last wins).
 */
export function mergeRegistries(
  base: PrefabAuditInput[],
  additions: PrefabAuditInput[]
): PrefabAuditInput[] {
  const byId = new Map<string, PrefabAuditInput>();
  for (const prefab of [...base, ...additions]) {
    byId.set(prefab.prefabId, prefab);
  }
  return Array.from(byId.values());
}

// ── Similarity primitives ────────────────────────────────────────────────────

export function jaccard(a: Iterable<string>, b: Iterable<string>): number {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size === 0 && sb.size === 0) return 0;
  let inter = 0;
  for (const item of sa) if (sb.has(item)) inter += 1;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * Character bigram Jaccard over the concatenation of a prefab's examples. This
 * is the "example char n-gram similarity" — robust to small wording differences
 * and language-agnostic (works for Chinese 2-grams too).
 */
export function exampleCharNgramSimilarity(a: string[], b: string[], n = 2): number {
  return jaccard(charNgrams(a.join(' '), n), charNgrams(b.join(' '), n));
}

function charNgrams(text: string, n: number): Set<string> {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length < n) return new Set(cleaned ? [cleaned] : []);
  const grams = new Set<string>();
  for (let i = 0; i <= cleaned.length - n; i += 1) {
    grams.add(cleaned.slice(i, i + n));
  }
  return grams;
}

/** Tag overlap: Jaccard over the union of all tag categories. */
export function tagOverlap(a: PrefabAuditInput, b: PrefabAuditInput): number {
  return jaccard([...a.domainTags, ...a.taskTags, ...a.uiIntentTags], [
    ...b.domainTags,
    ...b.taskTags,
    ...b.uiIntentTags
  ]);
}

/** Slot overlap: Jaccard over required + optional slots. */
export function slotOverlap(a: PrefabAuditInput, b: PrefabAuditInput): number {
  return jaccard([...a.requiredSlots, ...a.optionalSlots], [...b.requiredSlots, ...b.optionalSlots]);
}

// ── Pairwise overlap ─────────────────────────────────────────────────────────

/** Composite severity (0-1) from the four overlap signals. */
export function overlapSeverity(o: {
  keywordJaccard: number;
  exampleSimilarity: number;
  tagOverlap: number;
  slotOverlap: number;
  sameDomain: boolean;
  sameTask: boolean;
}): number {
  // Keywords + examples dominate; tags/slots amplify when on the same axis.
  const base = Math.max(o.keywordJaccard, o.exampleSimilarity) * 0.7 + Math.max(o.tagOverlap, o.slotOverlap) * 0.3;
  const axisBoost = o.sameDomain && o.sameTask ? 0.15 : o.sameDomain || o.sameTask ? 0.07 : 0;
  return Math.min(1, base + axisBoost);
}

export function computeAllOverlaps(prefabs: PrefabAuditInput[]): PrefabOverlap[] {
  const overlaps: PrefabOverlap[] = [];
  for (let i = 0; i < prefabs.length; i += 1) {
    for (let j = i + 1; j < prefabs.length; j += 1) {
      const a = prefabs[i];
      const b = prefabs[j];
      const keywordJaccard = jaccard(a.keywords, b.keywords);
      const exSim = exampleCharNgramSimilarity(a.examples, b.examples);
      const tagOv = tagOverlap(a, b);
      const slotOv = slotOverlap(a, b);
      const sameDomain = a.domainTags.some((t) => b.domainTags.includes(t));
      const sameTask = a.taskTags.some((t) => b.taskTags.includes(t));
      overlaps.push({
        a: a.prefabId,
        b: b.prefabId,
        keywordJaccard,
        exampleSimilarity: exSim,
        tagOverlap: tagOv,
        slotOverlap: slotOv,
        sameDomain,
        sameTask,
        severity: overlapSeverity({ keywordJaccard, exampleSimilarity: exSim, tagOverlap: tagOv, slotOverlap: slotOv, sameDomain, sameTask })
      });
    }
  }
  return overlaps;
}

// ── Risk flags ───────────────────────────────────────────────────────────────

const GENERIC_PREFIX = 'generic.';

function isGeneric(prefabId: string): boolean {
  return prefabId.startsWith(GENERIC_PREFIX);
}

const HIGH_KEYWORD_THRESHOLD = 0.35;
const HIGH_EXAMPLE_THRESHOLD = 0.35;

/**
 * Flag high-risk overlaps. A single overlap pair can surface at most one kind
 * (most-specific first). Thresholds are intentionally conservative so a noisy
 * report does not drown real signal.
 */
export function flagOverlapRisks(overlaps: PrefabOverlap[]): OverlapRiskFlag[] {
  const flags: OverlapRiskFlag[] = [];
  for (const o of overlaps) {
    let kind: OverlapRiskKind = 'none';
    const evidence: string[] = [];

    const genericA = isGeneric(o.a);
    const genericB = isGeneric(o.b);

    // 1. generic ↔ specialized bleed: generic shares keywords/examples with a
    //    specialized prefab on the same task -> the generic is too broad.
    if ((genericA !== genericB) && (o.keywordJaccard >= 0.25 || o.exampleSimilarity >= 0.25) && o.sameTask) {
      kind = 'generic_specialized_bleed';
      evidence.push(
        `${genericA ? o.a : o.b} (generic) shares keywords=${o.keywordJaccard.toFixed(2)} / examples=${o.exampleSimilarity.toFixed(2)} with specialized ${genericA ? o.b : o.a}`
      );
    }
    // 2. same domain + same task + high keyword/example overlap -> merge or clarify boundary.
    else if (o.sameDomain && o.sameTask && (o.keywordJaccard >= HIGH_KEYWORD_THRESHOLD || o.exampleSimilarity >= HIGH_EXAMPLE_THRESHOLD)) {
      kind = 'same_domain_task_overlap';
      evidence.push(
        `same domain+task; keyword Jaccard=${o.keywordJaccard.toFixed(2)} example sim=${o.exampleSimilarity.toFixed(2)}`
      );
    }
    // 3. same required+optional slots but NOT same task -> ambiguous boundary.
    else if (o.slotOverlap >= 0.6 && !o.sameTask && o.keywordJaccard < 0.2) {
      kind = 'same_slots_ambiguous_boundary';
      evidence.push(`slot overlap=${o.slotOverlap.toFixed(2)} but different task — slots alone cannot disambiguate`);
    }

    if (kind !== 'none') {
      flags.push({ prefabA: o.a, prefabB: o.b, kind, severity: o.severity, evidence });
    }
  }
  // Highest-severity first.
  return flags.sort((x, y) => y.severity - x.severity);
}

// ── Coverage health ──────────────────────────────────────────────────────────

function countBy<T>(items: T[], keyFn: (item: T) => string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    for (const key of keyFn(item)) {
      out[key] = (out[key] ?? 0) + 1;
    }
  }
  return out;
}

export function computeCoverageHealth(prefabs: PrefabAuditInput[]): PrefabCoverageHealth {
  const total = prefabs.length;
  const genericCount = prefabs.filter((p) => isGeneric(p.prefabId)).length;
  const withContract = prefabs.filter((p) => p.contentContract).length;
  const missingContract = prefabs.filter((p) => !p.contentContract).map((p) => p.prefabId);
  // Data-flow concern: medium/high-risk prefabs without a bounded content
  // contract. Renamed so it is NOT mistaken for a confirmation audit.
  const riskWithoutContentContract = prefabs
    .filter((p) => (p.riskLevel === 'high' || p.riskLevel === 'medium') && !p.contentContract)
    .map((p) => p.prefabId);
  // Genuine safety gap: HIGH-risk prefabs (destructive/payment) that do NOT
  // declare an explicit confirmation gate. This is the real confirmation check.
  const highRiskWithoutConfirmation = prefabs
    .filter((p) => p.riskLevel === 'high' && !p.requiresConfirmation)
    .map((p) => p.prefabId);

  return {
    prefabCount: total,
    byDomain: countBy(prefabs, (p) => p.domainTags),
    byTask: countBy(prefabs, (p) => p.taskTags),
    byUiIntent: countBy(prefabs, (p) => p.uiIntentTags),
    genericRatio: total ? genericCount / total : 0,
    contentContractCoverageRatio: total ? withContract / total : 0,
    riskWithoutContentContract,
    highRiskWithoutConfirmation,
    missingContentContract: missingContract
  };
}

// ── Overview score + suggestions ─────────────────────────────────────────────

/**
 * Overview score 0-100. Penalizes: average top-10 overlap severity, generic
 * ratio, missing contentContract ratio, risk-flag count.
 */
export function computeOverviewScore(
  topOverlaps: PrefabOverlap[],
  health: PrefabCoverageHealth,
  riskFlagCount: number
): number {
  const avgTopSeverity = topOverlaps.length
    ? topOverlaps.slice(0, 10).reduce((sum, o) => sum + o.severity, 0) / Math.min(10, topOverlaps.length)
    : 0;
  const missingContractRatio = health.prefabCount ? health.missingContentContract.length / health.prefabCount : 0;
  // Weighted penalty (each capped at its contribution ceiling).
  const penalty =
    Math.min(1, avgTopSeverity) * 35 +
    Math.min(1, health.genericRatio / 0.3) * 15 +
    Math.min(1, missingContractRatio) * 20 +
    Math.min(1, riskFlagCount / 8) * 30;
  return Math.round(Math.max(0, 100 - penalty));
}

export function suggestMergesAndSplits(
  overlaps: PrefabOverlap[],
  prefabs: PrefabAuditInput[]
): {
  suggestedMerges: Array<{ prefabs: string[]; reason: string }>;
  suggestedSplits: Array<{ prefabId: string; reason: string }>;
} {
  const suggestedMerges: Array<{ prefabs: string[]; reason: string }> = [];
  // Merge: same domain+task with very high overlap.
  const seen = new Set<string>();
  for (const o of overlaps) {
    if (o.sameDomain && o.sameTask && o.severity >= 0.6) {
      const key = [o.a, o.b].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      suggestedMerges.push({
        prefabs: [o.a, o.b],
        reason: `same domain+task, severity ${o.severity.toFixed(2)} (keyword ${o.keywordJaccard.toFixed(2)} / example ${o.exampleSimilarity.toFixed(2)})`
      });
    }
  }
  // Split: a single prefab with many examples spanning multiple distinct
  // domains/tasks (heuristic — counts unique domain tags among keywords).
  const suggestedSplits: Array<{ prefabId: string; reason: string }> = [];
  for (const p of prefabs) {
    if (p.domainTags.length >= 3 && p.keywords.length >= 12) {
      suggestedSplits.push({
        prefabId: p.prefabId,
        reason: `spans ${p.domainTags.length} domains with ${p.keywords.length} keywords — consider splitting by domain`
      });
    }
  }
  return { suggestedMerges, suggestedSplits };
}

// ── Top-level audit ──────────────────────────────────────────────────────────

export function runPrefabAudit(prefabs: PrefabAuditInput[]): PrefabAuditReport {
  const overlaps = computeAllOverlaps(prefabs).sort((a, b) => b.severity - a.severity);
  const topOverlaps = overlaps.slice(0, 15);
  const riskFlags = flagOverlapRisks(overlaps);
  const coverageHealth = computeCoverageHealth(prefabs);
  const overviewScore = computeOverviewScore(topOverlaps, coverageHealth, riskFlags.length);
  const { suggestedMerges, suggestedSplits } = suggestMergesAndSplits(overlaps, prefabs);

  return {
    version: 'prefab-audit.0.1',
    generatedAt: new Date().toISOString(),
    prefabCount: prefabs.length,
    overlaps,
    topOverlaps,
    riskFlags,
    coverageHealth,
    overviewScore,
    suggestedMerges,
    suggestedSplits
  };
}

/**
 * Render an audit report to a human-readable Markdown summary. Pure function so
 * the report shape can be unit-tested independently of the CLI.
 */
export function renderAuditMarkdown(report: PrefabAuditReport): string {
  const h = report.coverageHealth;
  const lines: string[] = [];
  lines.push(`# Prefab Orthogonality Audit`);
  lines.push('');
  lines.push(`- **Generated:** ${report.generatedAt}`);
  lines.push(`- **Prefabs audited:** ${report.prefabCount}`);
  lines.push(`- **Overview score:** ${report.overviewScore} / 100`);
  lines.push(`- **Generic ratio:** ${(h.genericRatio * 100).toFixed(1)}%`);
  lines.push(`- **contentContract coverage:** ${(h.contentContractCoverageRatio * 100).toFixed(1)}%`);
  lines.push(`- **Risk flags:** ${report.riskFlags.length}`);
  lines.push('');

  lines.push('## Top overlap pairs');
  if (report.topOverlaps.length === 0) {
    lines.push('_No overlaps above threshold._');
  } else {
    lines.push('| A | B | keyword Jaccard | example sim | tag | slot | sev |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const o of report.topOverlaps.slice(0, 12)) {
      lines.push(
        `| ${o.a} | ${o.b} | ${o.keywordJaccard.toFixed(2)} | ${o.exampleSimilarity.toFixed(2)} | ${o.tagOverlap.toFixed(2)} | ${o.slotOverlap.toFixed(2)} | ${o.severity.toFixed(2)} |`
      );
    }
  }
  lines.push('');

  lines.push('## Generic overuse risks');
  const genericFlags = report.riskFlags.filter((f) => f.kind === 'generic_specialized_bleed');
  if (genericFlags.length === 0) lines.push('_None._');
  for (const f of genericFlags) lines.push(`- **${f.prefabA} ↔ ${f.prefabB}** — ${f.evidence.join('; ')}`);
  lines.push('');

  lines.push('## Missing contentContract');
  if (h.missingContentContract.length === 0) {
    lines.push('_All prefabs declare a contentContract._');
  } else {
    for (const id of h.missingContentContract) lines.push(`- ${id}`);
  }
  lines.push('');

  lines.push('## Risk prefabs without confirmation gate (safety)');
  if (h.highRiskWithoutConfirmation.length === 0) {
    lines.push('_All high-risk prefabs declare an explicit confirmation gate._');
  } else {
    for (const id of h.highRiskWithoutConfirmation) lines.push(`- ${id} (high-risk, no requiresConfirmation)`);
  }
  lines.push('');

  lines.push('## Risk prefabs without contentContract (data-flow)');
  if (h.riskWithoutContentContract.length === 0) {
    lines.push('_All high/medium-risk prefabs carry a contentContract (bounded data flow)._');
  } else {
    for (const id of h.riskWithoutContentContract) lines.push(`- ${id} (risk without contentContract)`);
  }
  lines.push('');

  lines.push('## Suggested merges');
  if (report.suggestedMerges.length === 0) lines.push('_None._');
  for (const m of report.suggestedMerges) lines.push(`- ${m.prefabs.join(' + ')} — ${m.reason}`);
  lines.push('');

  lines.push('## Suggested splits');
  if (report.suggestedSplits.length === 0) lines.push('_None._');
  for (const s of report.suggestedSplits) lines.push(`- **${s.prefabId}** — ${s.reason}`);
  lines.push('');

  return lines.join('\n');
}
