import { describe, expect, it } from 'vitest';
import type { PrefabAuditInput } from './prefab-audit-types';
import {
  mergeRegistries,
  jaccard,
  exampleCharNgramSimilarity,
  computeAllOverlaps,
  flagOverlapRisks,
  computeCoverageHealth,
  computeOverviewScore,
  runPrefabAudit
} from './prefab-audit-engine';

function prefab(overrides: Partial<PrefabAuditInput> & { prefabId: string }): PrefabAuditInput {
  return {
    intentId: overrides.prefabId,
    title: overrides.prefabId,
    description: '',
    keywords: [],
    examples: [],
    domainTags: [],
    taskTags: [],
    uiIntentTags: [],
    dataNeeds: [],
    requiredSlots: [],
    optionalSlots: [],
    riskLevel: 'low',
    ...overrides
  };
}

describe('prefab-audit primitives', () => {
  it('jaccard handles identical / disjoint / empty', () => {
    expect(jaccard(['a', 'b'], ['a', 'b'])).toBe(1);
    expect(jaccard(['a'], ['b'])).toBe(0);
    expect(jaccard([], [])).toBe(0);
  });

  it('example char n-gram similarity is high for near-duplicate examples', () => {
    const a = ['帮我比较 Mac Studio 和 DGX Spark 的功耗'];
    const b = ['帮我比较 Mac Studio 和 DGX Spark 的功耗与价格'];
    expect(exampleCharNgramSimilarity(a, b)).toBeGreaterThan(0.6);
    expect(exampleCharNgramSimilarity(['买耳机'], ['打车去机场'])).toBeLessThan(0.2);
  });
});

describe('prefab-audit overlap + risk flags', () => {
  it('flags same domain+task with high keyword overlap', () => {
    const a = prefab({
      prefabId: 'product.spec_compare',
      keywords: ['比较', '对比', '规格', '功耗', '显卡'],
      examples: ['比较两台工作站的功耗'],
      domainTags: ['product'],
      taskTags: ['compare']
    });
    const b = prefab({
      prefabId: 'product.benchmark_compare',
      keywords: ['比较', '对比', '规格', '基准', '性能'],
      examples: ['对比两个方案的基准'],
      domainTags: ['product'],
      taskTags: ['compare']
    });
    const overlaps = computeAllOverlaps([a, b]);
    const flags = flagOverlapRisks(overlaps);
    expect(flags.length).toBeGreaterThan(0);
    expect(flags.some((f) => f.kind === 'same_domain_task_overlap' && f.prefabA === 'product.spec_compare')).toBe(true);
  });

  it('flags generic ↔ specialized bleed on the same task', () => {
    const generic = prefab({
      prefabId: 'generic.comparison_card',
      keywords: ['对比', '比较', '方案', '选择', '优劣'],
      examples: ['对比这几个方案的优劣'],
      domainTags: ['generic'],
      taskTags: ['compare']
    });
    const specialized = prefab({
      prefabId: 'product.comparison_matrix',
      keywords: ['对比', '比较', '规格', '功耗'],
      examples: ['对比 Mac Studio 和 DGX Spark 的规格'],
      domainTags: ['product'],
      taskTags: ['compare']
    });
    const overlaps = computeAllOverlaps([generic, specialized]);
    const flags = flagOverlapRisks(overlaps);
    expect(flags.some((f) => f.kind === 'generic_specialized_bleed')).toBe(true);
  });

  it('flags same-slots ambiguous boundary when slots overlap but task differs', () => {
    const a = prefab({
      prefabId: 'a.set_alarm',
      keywords: ['闹钟', '提醒', '叫醒'],
      requiredSlots: ['time'],
      optionalSlots: ['label'],
      domainTags: ['time'],
      taskTags: ['remind']
    });
    const b = prefab({
      prefabId: 'b.set_timer',
      keywords: ['倒计时', '定时器'],
      requiredSlots: ['time'],
      optionalSlots: ['label'],
      domainTags: ['time'],
      taskTags: ['count']
    });
    const overlaps = computeAllOverlaps([a, b]);
    const flags = flagOverlapRisks(overlaps);
    expect(flags.some((f) => f.kind === 'same_slots_ambiguous_boundary')).toBe(true);
  });

  it('does NOT flag unrelated prefabs with low overlap', () => {
    const a = prefab({ prefabId: 'weather.advice', keywords: ['天气', '雨', '伞'], taskTags: ['query'], domainTags: ['weather'] });
    const b = prefab({ prefabId: 'mobility.ride', keywords: ['打车', '叫车'], taskTags: ['book'], domainTags: ['mobility'] });
    const flags = flagOverlapRisks(computeAllOverlaps([a, b]));
    expect(flags).toEqual([]);
  });
});

describe('prefab-audit coverage health + overview', () => {
  it('counts prefabs by domain/task/uiIntent and computes ratios', () => {
    const prefabs = [
      prefab({ prefabId: 'weather.a', domainTags: ['weather'], taskTags: ['query'] }),
      prefab({ prefabId: 'weather.b', domainTags: ['weather'], taskTags: ['action'] }),
      prefab({ prefabId: 'generic.status', domainTags: ['generic'], taskTags: ['view'] }),
      prefab({ prefabId: 'product.compare', domainTags: ['product'], taskTags: ['compare'], contentContract: { minSubjects: 2 } })
    ];
    const health = computeCoverageHealth(prefabs);
    expect(health.prefabCount).toBe(4);
    expect(health.byDomain.weather).toBe(2);
    expect(health.genericRatio).toBeCloseTo(0.25);
    expect(health.contentContractCoverageRatio).toBeCloseTo(0.25);
    expect(health.missingContentContract).not.toContain('product.compare');
    expect(health.missingContentContract).toContain('weather.a');
  });

  it('separates riskWithoutContentContract (data-flow) from highRiskWithoutConfirmation (safety)', () => {
    const prefabs = [
      // high-risk WITH confirmation gate AND contentContract -> safe.
      prefab({ prefabId: 'safe.high', riskLevel: 'high', contentContract: { minSubjects: 1 }, requiresConfirmation: true }),
      // high-risk WITHOUT confirmation gate -> genuine safety gap.
      prefab({ prefabId: 'unsafe.high', riskLevel: 'high', contentContract: { minSubjects: 1 }, requiresConfirmation: false }),
      // medium-risk without contentContract -> data-flow concern only (not safety).
      prefab({ prefabId: 'midflow.medium', riskLevel: 'medium', requiresConfirmation: false })
    ];
    const health = computeCoverageHealth(prefabs);
    // Safety gap: only the high-risk prefab lacking confirmation.
    expect(health.highRiskWithoutConfirmation).toEqual(['unsafe.high']);
    // Data-flow concern: medium-risk without contentContract (high-risk prefabs
    // above both have contracts). Distinct list from the safety gap.
    expect(health.riskWithoutContentContract).toEqual(['midflow.medium']);
  });

  it('overview score drops as overlap severity / generic ratio / risk count rise', () => {
    const clean = computeOverviewScore(
      [],
      { prefabCount: 10, byDomain: {}, byTask: {}, byUiIntent: {}, genericRatio: 0.1, contentContractCoverageRatio: 1, riskWithoutContentContract: [], highRiskWithoutConfirmation: [], missingContentContract: [] },
      0
    );
    const noisy = computeOverviewScore(
      [{ a: 'x', b: 'y', keywordJaccard: 0.8, exampleSimilarity: 0.7, tagOverlap: 0.5, slotOverlap: 0.5, sameDomain: true, sameTask: true, severity: 0.85 } as never],
      { prefabCount: 10, byDomain: {}, byTask: {}, byUiIntent: {}, genericRatio: 0.4, contentContractCoverageRatio: 0.2, riskWithoutContentContract: [], highRiskWithoutConfirmation: [], missingContentContract: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
      8
    );
    expect(clean).toBeGreaterThan(noisy);
    expect(noisy).toBeLessThan(70);
  });

  it('runPrefabAudit produces a well-formed report', () => {
    const prefabs = [
      prefab({ prefabId: 'generic.comparison_card', keywords: ['对比', '比较'], taskTags: ['compare'], domainTags: ['generic'] }),
      prefab({ prefabId: 'product.comparison_matrix', keywords: ['对比', '比较', '规格'], taskTags: ['compare'], domainTags: ['product'], contentContract: { minSubjects: 2 } }),
      prefab({ prefabId: 'weather.advice', keywords: ['天气', '雨'], taskTags: ['query'], domainTags: ['weather'] })
    ];
    const report = runPrefabAudit(prefabs);
    expect(report.version).toBe('prefab-audit.0.1');
    expect(report.prefabCount).toBe(3);
    expect(report.overlaps.length).toBe(3); // C(3,2)
    expect(report.topOverlaps.length).toBeLessThanOrEqual(15);
    expect(typeof report.overviewScore).toBe('number');
    expect(report.coverageHealth.genericRatio).toBeCloseTo(1 / 3);
  });
});

describe('prefab-audit mergeRegistries', () => {
  it('de-duplicates by prefabId (additions override base)', () => {
    const base = [prefab({ prefabId: 'a.x', keywords: ['old'] })];
    const additions = [prefab({ prefabId: 'a.x', keywords: ['new'] }), prefab({ prefabId: 'b.y', keywords: ['b'] })];
    const merged = mergeRegistries(base, additions);
    expect(merged.length).toBe(2);
    expect(merged.find((p) => p.prefabId === 'a.x')?.keywords).toEqual(['new']);
  });
});
