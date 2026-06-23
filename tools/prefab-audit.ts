/**
 * CLI: prefab orthogonality audit.
 *
 * Merges registry-base + registry-additions, runs the audit, and writes
 * audit.json + audit.md to reports/prefab-audit/ (override with --out-dir).
 *
 * Usage:
 *   npm run prefab-audit
 *   npm run prefab-audit -- --out-dir reports/prefab-audit --min-overlap 0.3
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { runPrefabAudit, renderAuditMarkdown } from '../src/prefab-audit/prefab-audit-engine';
import type { PrefabAuditInput } from '../src/prefab-audit/prefab-audit-types';

interface RegistryEntryJson {
  intentId: string;
  prefabId: string;
  title: string;
  description: string;
  keywords?: string[];
  examples?: string[];
  riskLevel?: string;
  requiredSlots?: string[];
  optionalSlots?: string[];
  tags?: { domainTags?: string[]; taskTags?: string[]; uiIntentTags?: string[]; dataNeeds?: string[] };
  contentContract?: unknown;
  renderConfig?: { requiresConfirmation?: boolean; [k: string]: unknown };
}

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}
function numArg(name: string, fallback: number): number {
  const v = arg(name);
  return v ? Number(v) : fallback;
}

function readRegistry(file: string): PrefabAuditInput[] {
  const raw = JSON.parse(readFileSync(path.resolve(file), 'utf8')) as { prefabs: RegistryEntryJson[] };
  return raw.prefabs.map((entry) => ({
    prefabId: entry.prefabId,
    intentId: entry.intentId,
    title: entry.title,
    description: entry.description,
    keywords: entry.keywords ?? [],
    examples: entry.examples ?? [],
    domainTags: entry.tags?.domainTags ?? [],
    taskTags: entry.tags?.taskTags ?? [],
    uiIntentTags: entry.tags?.uiIntentTags ?? [],
    dataNeeds: entry.tags?.dataNeeds ?? [],
    requiredSlots: entry.requiredSlots ?? [],
    optionalSlots: entry.optionalSlots ?? [],
    riskLevel: entry.riskLevel ?? 'low',
    contentContract: entry.contentContract,
    requiresConfirmation: entry.renderConfig?.requiresConfirmation ?? false
  }));
}

function main() {
  const outDir = arg('out-dir') ?? path.resolve('reports/prefab-audit');
  const minOverlap = numArg('min-overlap', 0);

  const base = readRegistry('data/prefabs/registry-base.json');
  const additions = readRegistry('data/prefabs/registry-additions.json');
  // Merge: additions override base by prefabId.
  const byId = new Map<string, PrefabAuditInput>();
  for (const p of [...base, ...additions]) byId.set(p.prefabId, p);
  const prefabs = Array.from(byId.values());

  const report = runPrefabAudit(prefabs);
  // Apply min-overlap filter to the displayed top overlaps (does not change
  // the underlying audit; just the surfaced pairs).
  if (minOverlap > 0) {
    report.topOverlaps = report.topOverlaps.filter((o) => o.severity >= minOverlap);
  }

  mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'audit.json');
  const mdPath = path.join(outDir, 'audit.md');
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  writeFileSync(mdPath, renderAuditMarkdown(report), 'utf8');

  console.log(`[prefab-audit] audited ${report.prefabCount} prefabs`);
  console.log(`  overview score: ${report.overviewScore}/100`);
  console.log(`  risk flags: ${report.riskFlags.length}`);
  console.log(`  generic ratio: ${(report.coverageHealth.genericRatio * 100).toFixed(1)}%`);
  console.log(`  contentContract coverage: ${(report.coverageHealth.contentContractCoverageRatio * 100).toFixed(1)}%`);
  console.log(`  reports written: ${jsonPath}, ${mdPath}`);
}

main();
