import type { ModelScreenRecord } from './model-screen-types';

/**
 * Analyze a batch of model-screen records and derive the metrics the plan asks
 * for: Qwen/GLM agreement rates, topK-contains-GLM rate, generic overuse,
 * composition gap, semantic disagreement by category, missing-template count,
 * per-prefab hit distribution, confusion matrix, and typed suggestion candidates
 * (merge/split/missing_prefab/routing_rule_gap/model_finetune_candidate/
 * retrieval_candidate/human_label_needed).
 *
 * All metrics are deterministic functions of the records array.
 */

export interface ModelScreenMetrics {
  total: number;
  qwenSuccess: number;
  glmSuccess: number;
  /** Records where BOTH screens succeeded — the denominator for quality metrics
   * so provider errors / parse errors are never misread as template-quality
   * disagreement. */
  validPairs: number;
  primaryPrefabAgreementRate: number;
  selectedToolAgreementRate: number;
  topKContainsGlmPrimaryRate: number;
  qwenGenericOveruseRate: number;
  glmGenericOveruseRate: number;
  compositionGapRate: number;
  semanticDisagreementRate: number;
  missingTemplateCandidateCount: number;
  humanLabelNeededCount: number;
  qwenPrefabHitDistribution: Record<string, number>;
  glmPrefabHitDistribution: Record<string, number>;
  /** confusion[glmPrimary][qwenPrimary] = count; null primary -> "null". */
  confusionMatrix: Record<string, Record<string, number>>;
  disagreementByCategory: Record<string, number>;
  /** Same metrics computed over valid pairs only (both screens success). Core
   * template-quality judgments should use these, not the all-records rates. */
  validPair: {
    count: number;
    primaryPrefabAgreementRate: number;
    selectedToolAgreementRate: number;
    topKContainsGlmPrimaryRate: number;
    qwenGenericOveruseRate: number;
    glmGenericOveruseRate: number;
    compositionGapRate: number;
    semanticDisagreementRate: number;
  };
}

export type SuggestionKind =
  | 'merge_candidate'
  | 'split_candidate'
  | 'missing_prefab'
  | 'routing_rule_gap'
  | 'model_finetune_candidate'
  | 'retrieval_candidate'
  | 'human_label_needed';

export interface SuggestionCandidate {
  kind: SuggestionKind;
  prompt: string;
  recordId: string;
  qwenPrimary: string | null;
  glmPrimary: string | null;
  evidence: string[];
}

export interface TemplateGapCandidate {
  recordId: string;
  prompt: string;
  gapType: string;
  suggestedPrefabId: string | null;
  confidence: number;
}

export interface FinetuneCandidate {
  recordId: string;
  prompt: string;
  kind: 'preference_pair' | 'hard_negative';
  qwenPrimary: string | null;
  glmPrimary: string | null;
  evidence: string[];
}

export interface AnalysisSummary {
  metrics: ModelScreenMetrics;
  suggestions: SuggestionCandidate[];
  templateGapCandidates: TemplateGapCandidate[];
  finetuneCandidates: FinetuneCandidate[];
}

function isGeneric(prefabId: string | null): boolean {
  return prefabId !== null && prefabId.startsWith('generic.');
}

function topKContains(record: ModelScreenRecord, prefabId: string | null): boolean {
  if (!prefabId) return false;
  return record.qwenScreen.topCandidates.some((c) => c.prefabId === prefabId);
}

function inc(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

export function analyzeModelScreenRecords(records: ModelScreenRecord[]): AnalysisSummary {
  const total = records.length;
  const metrics: ModelScreenMetrics = {
    total,
    qwenSuccess: 0,
    glmSuccess: 0,
    validPairs: 0,
    primaryPrefabAgreementRate: 0,
    selectedToolAgreementRate: 0,
    topKContainsGlmPrimaryRate: 0,
    qwenGenericOveruseRate: 0,
    glmGenericOveruseRate: 0,
    compositionGapRate: 0,
    semanticDisagreementRate: 0,
    missingTemplateCandidateCount: 0,
    humanLabelNeededCount: 0,
    qwenPrefabHitDistribution: {},
    glmPrefabHitDistribution: {},
    confusionMatrix: {},
    disagreementByCategory: {},
    validPair: {
      count: 0,
      primaryPrefabAgreementRate: 0,
      selectedToolAgreementRate: 0,
      topKContainsGlmPrimaryRate: 0,
      qwenGenericOveruseRate: 0,
      glmGenericOveruseRate: 0,
      compositionGapRate: 0,
      semanticDisagreementRate: 0
    }
  };

  const suggestions: SuggestionCandidate[] = [];
  const templateGapCandidates: TemplateGapCandidate[] = [];
  const finetuneCandidates: FinetuneCandidate[] = [];

  let agreePrimary = 0;
  let agreeTools = 0;
  let topKHit = 0;
  let qwenGeneric = 0;
  let glmGeneric = 0;
  let compositionGap = 0;
  let semanticDisagreement = 0;
  // Valid-pair-only counters (both screens success) — the trustworthy
  // denominator for template-quality metrics.
  let vpAgreePrimary = 0;
  let vpAgreeTools = 0;
  let vpTopKHit = 0;
  let vpQwenGeneric = 0;
  let vpGlmGeneric = 0;
  let vpCompositionGap = 0;
  let vpSemanticDisagreement = 0;

  for (const record of records) {
    const q = record.qwenScreen;
    const g = record.glmScreen;
    const qwenPrimary = q.primaryPrefabId;
    const glmPrimary = g.primaryPrefabId;
    const qwenOk = q.status === 'success';
    const glmOk = g.status === 'success';
    const validPair = qwenOk && glmOk;

    if (qwenOk) metrics.qwenSuccess += 1;
    if (glmOk) metrics.glmSuccess += 1;
    if (validPair) metrics.validPairs += 1;
    if (record.comparison.samePrimaryPrefab) agreePrimary += 1;
    if (record.comparison.sameSelectedTools) agreeTools += 1;
    if (topKContains(record, glmPrimary)) topKHit += 1;
    if (isGeneric(qwenPrimary) && !isGeneric(glmPrimary)) qwenGeneric += 1;
    if (isGeneric(glmPrimary)) glmGeneric += 1;
    if (record.templateGap.gapType === 'composition_gap') compositionGap += 1;
    if (record.templateGap.gapType === 'semantic_disagreement') semanticDisagreement += 1;
    if (record.templateGap.gapType === 'missing_template_candidate') metrics.missingTemplateCandidateCount += 1;
    if (record.trainingTarget.targetSource === 'human_needed') metrics.humanLabelNeededCount += 1;

    // Valid-pair-only quality counters. Provider errors / parse errors must not
    // be miscounted as semantic disagreement or template gaps.
    if (validPair) {
      if (record.comparison.samePrimaryPrefab) vpAgreePrimary += 1;
      if (record.comparison.sameSelectedTools) vpAgreeTools += 1;
      if (topKContains(record, glmPrimary)) vpTopKHit += 1;
      if (isGeneric(qwenPrimary) && !isGeneric(glmPrimary)) vpQwenGeneric += 1;
      if (isGeneric(glmPrimary)) vpGlmGeneric += 1;
      if (record.templateGap.gapType === 'composition_gap') vpCompositionGap += 1;
      if (record.templateGap.gapType === 'semantic_disagreement') vpSemanticDisagreement += 1;
    }

    // Hit distribution (primary prefab).
    inc(metrics.qwenPrefabHitDistribution, qwenPrimary ?? 'null');
    inc(metrics.glmPrefabHitDistribution, glmPrimary ?? 'null');

    // Confusion matrix: rows = GLM primary, cols = Qwen primary.
    const row = glmPrimary ?? 'null';
    const col = qwenPrimary ?? 'null';
    if (!metrics.confusionMatrix[row]) metrics.confusionMatrix[row] = {};
    inc(metrics.confusionMatrix[row], col);

    // Disagreement by category (uses record.id prefix or gap type as proxy).
    if (!record.comparison.samePrimaryPrefab) {
      const category = record.id.split('.').slice(1, -1).join('.') || 'unknown';
      inc(metrics.disagreementByCategory, category);
    }

    // ── Typed suggestions ──
    const base = { prompt: record.prompt, recordId: record.id, qwenPrimary, glmPrimary };

    if (record.templateGap.gapType === 'qwen_generic_overuse') {
      finetuneCandidates.push({ ...base, kind: 'preference_pair', evidence: record.templateGap.evidence });
      suggestions.push({ ...base, kind: 'model_finetune_candidate', evidence: ['Qwen collapsed to generic while GLM picked a specialized prefab'] });
    }
    if (record.templateGap.gapType === 'semantic_disagreement' && !topKContains(record, glmPrimary)) {
      // GLM's prefab was NOT in Qwen's topK -> retrieval gap (Qwen retriever missed it).
      suggestions.push({ ...base, kind: 'retrieval_candidate', evidence: [`GLM primary "${glmPrimary}" absent from Qwen topK`] });
      suggestions.push({ ...base, kind: 'routing_rule_gap', evidence: ['disagreement + GLM primary outside topK — likely missing intent rule'] });
    } else if (record.templateGap.gapType === 'semantic_disagreement' && topKContains(record, glmPrimary)) {
      // GLM's prefab WAS in topK but Qwen chose otherwise -> hard negative for finetune.
      finetuneCandidates.push({ ...base, kind: 'hard_negative', evidence: [`Qwen chose "${qwenPrimary}" but GLM-correct "${glmPrimary}" was in topK`] });
      suggestions.push({ ...base, kind: 'model_finetune_candidate', evidence: ['Qwen selected wrong prefab despite correct candidate in topK'] });
    }
    if (record.templateGap.gapType === 'missing_template_candidate') {
      suggestions.push({ ...base, kind: 'missing_prefab', evidence: record.templateGap.evidence });
    }
    if (record.templateGap.gapType === 'composition_gap') {
      suggestions.push({ ...base, kind: 'model_finetune_candidate', evidence: ['Qwen collapsed a multi-prefab intent to a single prefab'] });
    }
    if (record.trainingTarget.targetSource === 'human_needed') {
      suggestions.push({ ...base, kind: 'human_label_needed', evidence: ['both screens failed — needs manual annotation'] });
    }
    if (record.templateGap.gapType !== 'none') {
      templateGapCandidates.push({
        recordId: record.id,
        prompt: record.prompt,
        gapType: record.templateGap.gapType,
        suggestedPrefabId: record.templateGap.suggestedPrefabId,
        confidence: record.templateGap.confidence
      });
    }
  }

  metrics.primaryPrefabAgreementRate = total ? agreePrimary / total : 0;
  metrics.selectedToolAgreementRate = total ? agreeTools / total : 0;
  metrics.topKContainsGlmPrimaryRate = total ? topKHit / total : 0;
  metrics.qwenGenericOveruseRate = total ? qwenGeneric / total : 0;
  metrics.glmGenericOveruseRate = total ? glmGeneric / total : 0;
  metrics.compositionGapRate = total ? compositionGap / total : 0;
  metrics.semanticDisagreementRate = total ? semanticDisagreement / total : 0;

  // Valid-pair-only rates — the trustworthy denominator for template-quality
  // judgments. Provider errors / parse errors are excluded.
  const vp = metrics.validPairs;
  metrics.validPair = {
    count: vp,
    primaryPrefabAgreementRate: vp ? vpAgreePrimary / vp : 0,
    selectedToolAgreementRate: vp ? vpAgreeTools / vp : 0,
    topKContainsGlmPrimaryRate: vp ? vpTopKHit / vp : 0,
    qwenGenericOveruseRate: vp ? vpQwenGeneric / vp : 0,
    glmGenericOveruseRate: vp ? vpGlmGeneric / vp : 0,
    compositionGapRate: vp ? vpCompositionGap / vp : 0,
    semanticDisagreementRate: vp ? vpSemanticDisagreement / vp : 0
  };

  return { metrics, suggestions, templateGapCandidates, finetuneCandidates };
}

/** Render an analysis summary to Markdown. Pure function. */
export function renderAnalysisMarkdown(summary: AnalysisSummary): string {
  const m = summary.metrics;
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const lines: string[] = [];
  lines.push('# Model Screen Batch Analysis');
  lines.push('');
  lines.push(`- **Records:** ${m.total} (valid pairs: ${m.validPairs})`);
  lines.push(`- **Qwen success:** ${m.qwenSuccess} · **GLM success:** ${m.glmSuccess}`);
  lines.push(`- **Primary prefab agreement:** ${pct(m.primaryPrefabAgreementRate)} (valid pairs: ${pct(m.validPair.primaryPrefabAgreementRate)})`);
  lines.push(`- **Selected tool agreement:** ${pct(m.selectedToolAgreementRate)} (valid pairs: ${pct(m.validPair.selectedToolAgreementRate)})`);
  lines.push(`- **topK contains GLM primary:** ${pct(m.topKContainsGlmPrimaryRate)} (valid pairs: ${pct(m.validPair.topKContainsGlmPrimaryRate)})`);
  lines.push(`- **Qwen generic overuse:** ${pct(m.qwenGenericOveruseRate)} (valid pairs: ${pct(m.validPair.qwenGenericOveruseRate)})`);
  lines.push(`- **GLM generic overuse:** ${pct(m.glmGenericOveruseRate)} (valid pairs: ${pct(m.validPair.glmGenericOveruseRate)})`);
  lines.push(`- **Composition gap:** ${pct(m.compositionGapRate)} (valid pairs: ${pct(m.validPair.compositionGapRate)}) · **Semantic disagreement:** ${pct(m.semanticDisagreementRate)} (valid pairs: ${pct(m.validPair.semanticDisagreementRate)})`);
  lines.push(`- **Missing template candidates:** ${m.missingTemplateCandidateCount}`);
  lines.push(`- **Human-label needed:** ${m.humanLabelNeededCount}`);
  lines.push('');
  lines.push('> Rates shown as "(valid pairs: X%)" exclude provider_error / parse_error records — use those for template-quality judgments.');

  lines.push('## Suggestions by kind');
  const byKind: Record<string, number> = {};
  for (const s of summary.suggestions) byKind[s.kind] = (byKind[s.kind] ?? 0) + 1;
  const kinds = Object.keys(byKind).sort((a, b) => byKind[b] - byKind[a]);
  if (kinds.length === 0) lines.push('_None._');
  for (const k of kinds) lines.push(`- **${k}:** ${byKind[k]}`);
  lines.push('');

  lines.push('## Qwen primary prefab distribution');
  const qSorted = Object.entries(m.qwenPrefabHitDistribution).sort((a, b) => b[1] - a[1]);
  for (const [prefab, count] of qSorted.slice(0, 12)) lines.push(`- ${prefab}: ${count}`);
  lines.push('');

  lines.push('## GLM primary prefab distribution');
  const gSorted = Object.entries(m.glmPrefabHitDistribution).sort((a, b) => b[1] - a[1]);
  for (const [prefab, count] of gSorted.slice(0, 12)) lines.push(`- ${prefab}: ${count}`);
  lines.push('');

  if (Object.keys(m.disagreementByCategory).length > 0) {
    lines.push('## Disagreement by category');
    for (const [cat, count] of Object.entries(m.disagreementByCategory).sort((a, b) => b[1] - a[1])) {
      lines.push(`- ${cat}: ${count}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
