import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import http, { type Server } from 'node:http';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright';
import { readJsonlCases } from '../../tools/jsonl';
import { scoreA2UI, validateA2UI } from '../shared/a2ui-validation';
import { scoreWithModel } from '../scoring/model-scorer';

export interface EvaluationOptions {
  input: string;
  outDir: string;
  modelScore?: boolean;
  browserExecutablePath?: string;
}

export async function runEvaluation(options: EvaluationOptions): Promise<void> {
  const screenshotDir = path.join(options.outDir, 'screenshots');
  const spreadsheetDir = path.join(options.outDir, 'spreadsheets');
  const cases = await readJsonlCases(options.input);

  await mkdir(screenshotDir, { recursive: true });
  await mkdir(spreadsheetDir, { recursive: true });

  const server = await startStaticServer();
  const browser = await chromium.launch({
    executablePath: options.browserExecutablePath ?? findLocalBrowser()
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const rows: Array<Record<string, unknown>> = [];

  try {
    for (const item of cases) {
      const startedAt = performance.now();
      const validation = validateA2UI(item.a2ui);
      const score = scoreA2UI(item.a2ui);
      const payload = encodeURIComponent(JSON.stringify({ id: item.id, intent: item.intent, a2ui: item.a2ui }));
      const url = `http://127.0.0.1:4173/?case=${payload}`;

      let screenshot = '';
      let renderSuccess = false;
      let renderError = '';
      try {
        await page.goto(url, { waitUntil: 'networkidle' });
        await page.locator('a2ui-renderer').waitFor({ state: 'attached', timeout: 5000 });
        screenshot = path.join(screenshotDir, `${safeName(item.id)}.png`);
        await page.screenshot({ path: screenshot, fullPage: true });
        renderSuccess = true;
      } catch (error) {
        renderError = (error as Error).message;
      }

      const modelScore = options.modelScore
        ? await scoreWithModel(item, {
            deterministic: {
              ...validation,
              renderSuccess,
              renderError,
              deterministicScore: score
            }
          })
        : null;

      rows.push({
        id: item.id,
        intent: item.intent,
        screen: item.a2ui.screen,
        profile: item.generator?.profile ?? '',
        generationMode: item.generationTrace?.generationMode ?? 'raw-a2ui',
        backend: item.generationTrace?.backend ?? '',
        compilerApplied: item.generationTrace?.compilerApplied ?? false,
        compilerTemplate: item.generationTrace?.compilerTemplate ?? '',
        modelContribution: item.generationTrace?.modelContribution ?? '',
        taskId: item.generationTrace?.taskId ?? '',
        recipeId: item.generationTrace?.recipeId ?? '',
        taskCardConfidence: item.generationTrace?.taskCardConfidence ?? null,
        recipeCompileSuccess: item.generationTrace?.recipeCompileSuccess ?? false,
        policyRepairs: item.generationTrace?.policyRepairs?.join('; ') ?? '',
        planParseSuccess: Boolean(item.generationTrace?.parsedPlan),
        taskCardParseSuccess: Boolean(item.generationTrace?.parsedTaskCardPlan),
        fewshotIds: item.generationTrace?.fewshotIds?.join(', ') ?? '',
        normalizationApplied: item.generationTrace?.normalizationApplied ?? false,
        normalizationReason: item.generationTrace?.normalizationReason ?? '',
        emptyCardsRaw: isEmptyCardsRaw(item.generationTrace?.extractedJson ?? item.generationTrace?.rawOutput),
        slotCoverage: slotCoverage(item),
        taskMatchAccuracy: taskMatchAccuracy(item),
        recipeMatchAccuracy: recipeMatchAccuracy(item),
        requiredSlotRecall: requiredSlotRecall(item),
        slotValueAccuracy: slotValueAccuracy(item),
        fallbackCorrectness: fallbackCorrectness(item),
        flowSignature: item.a2ui.cards.map((card) => card.type).join('>'),
        score,
        modelScore: modelScore?.score ?? null,
        modelSeverity: modelScore?.severity ?? null,
        modelRationale: modelScore?.rationale.join('; ') ?? '',
        modelFixes: modelScore?.fixes.join('; ') ?? '',
        schemaValid: validation.valid,
        graphReachable: validation.graphReachable,
        submitReachable: validation.submitReachable,
        renderSuccess,
        latencyMs: Math.round(performance.now() - startedAt),
        screenshot,
        errors: [...validation.errors, renderError].filter(Boolean).join('; ')
      });
    }
  } finally {
    await browser.close();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }

  await writeFile(path.join(options.outDir, 'evaluation.json'), JSON.stringify(rows, null, 2), 'utf8');
  await writeFile(path.join(options.outDir, 'dimension-summary.json'), JSON.stringify(buildSummary(rows), null, 2), 'utf8');
  await writeSpreadsheet(path.join(spreadsheetDir, 'evaluation.xlsx'), rows);
}

async function writeSpreadsheet(filePath: string, rows: Array<Record<string, unknown>>): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SLM-ui A2UI evaluator';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('evaluation');
  sheet.columns = [
    { header: 'id', key: 'id', width: 24 },
    { header: 'intent', key: 'intent', width: 40 },
    { header: 'screen', key: 'screen', width: 32 },
    { header: 'profile', key: 'profile', width: 18 },
    { header: 'generation_mode', key: 'generationMode', width: 18 },
    { header: 'backend', key: 'backend', width: 20 },
    { header: 'compiler_applied', key: 'compilerApplied', width: 18 },
    { header: 'compiler_template', key: 'compilerTemplate', width: 24 },
    { header: 'model_contribution', key: 'modelContribution', width: 20 },
    { header: 'task_id', key: 'taskId', width: 22 },
    { header: 'recipe_id', key: 'recipeId', width: 28 },
    { header: 'task_card_confidence', key: 'taskCardConfidence', width: 22 },
    { header: 'recipe_compile_success', key: 'recipeCompileSuccess', width: 24 },
    { header: 'policy_repairs', key: 'policyRepairs', width: 32 },
    { header: 'plan_parse_success', key: 'planParseSuccess', width: 18 },
    { header: 'task_card_parse_success', key: 'taskCardParseSuccess', width: 24 },
    { header: 'fewshot_ids', key: 'fewshotIds', width: 36 },
    { header: 'normalization_applied', key: 'normalizationApplied', width: 22 },
    { header: 'normalization_reason', key: 'normalizationReason', width: 28 },
    { header: 'empty_cards_raw', key: 'emptyCardsRaw', width: 18 },
    { header: 'slot_coverage', key: 'slotCoverage', width: 14 },
    { header: 'task_match_accuracy', key: 'taskMatchAccuracy', width: 22 },
    { header: 'recipe_match_accuracy', key: 'recipeMatchAccuracy', width: 24 },
    { header: 'required_slot_recall', key: 'requiredSlotRecall', width: 22 },
    { header: 'slot_value_accuracy', key: 'slotValueAccuracy', width: 22 },
    { header: 'fallback_correctness', key: 'fallbackCorrectness', width: 22 },
    { header: 'flow_signature', key: 'flowSignature', width: 24 },
    { header: 'score', key: 'score', width: 10 },
    { header: 'model_score', key: 'modelScore', width: 12 },
    { header: 'model_severity', key: 'modelSeverity', width: 16 },
    { header: 'model_rationale', key: 'modelRationale', width: 48 },
    { header: 'model_fixes', key: 'modelFixes', width: 48 },
    { header: 'schema_valid', key: 'schemaValid', width: 14 },
    { header: 'graph_reachable', key: 'graphReachable', width: 18 },
    { header: 'submit_reachable', key: 'submitReachable', width: 18 },
    { header: 'render_success', key: 'renderSuccess', width: 16 },
    { header: 'latency_ms', key: 'latencyMs', width: 12 },
    { header: 'screenshot', key: 'screenshot', width: 48 },
    { header: 'errors', key: 'errors', width: 60 }
  ];
  sheet.addRows(rows);
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  await workbook.xlsx.writeFile(filePath);
}

function safeName(value: string): string {
  return value.replace(/[^a-z0-9._-]/gi, '_');
}

function isEmptyCardsRaw(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const match = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : raw) as { cards?: unknown };
    return Array.isArray(parsed.cards) && parsed.cards.length === 0;
  } catch {
    return false;
  }
}

function slotCoverage(item: { a2ui: { cards: Array<{ fields?: Array<{ label: string; key: string }> }> }; intent: string }): number {
  const fields = item.a2ui.cards.flatMap((card) => card.fields ?? []);
  if (fields.length === 0) return 0;
  const hits = fields.filter((field) => item.intent.includes(field.label) || item.intent.toLowerCase().includes(field.key.toLowerCase())).length;
  return Math.round((hits / fields.length) * 100) / 100;
}

function taskMatchAccuracy(item: { generationTrace?: { taskId?: string }; expected?: unknown }): number | null {
  const expected = expectedRecord(item).expectedTaskId;
  if (!expected) return null;
  return item.generationTrace?.taskId === expected ? 1 : 0;
}

function recipeMatchAccuracy(item: { generationTrace?: { recipeId?: string }; expected?: unknown }): number | null {
  const expected = expectedRecord(item).expectedRecipeId;
  if (!expected) return null;
  return item.generationTrace?.recipeId === expected ? 1 : 0;
}

function requiredSlotRecall(item: { generationTrace?: { parsedTaskCardPlan?: unknown }; expected?: unknown }): number | null {
  const expected = normalizeExpectedSlots(expectedRecord(item).expectedSlots);
  const expectedKeys = Object.keys(expected);
  if (expectedKeys.length === 0) return null;
  const slots = taskCardSlots(item.generationTrace?.parsedTaskCardPlan);
  const hits = expectedKeys.filter((key) => slots[key]).length;
  return Math.round((hits / expectedKeys.length) * 100) / 100;
}

function slotValueAccuracy(item: { generationTrace?: { parsedTaskCardPlan?: unknown }; expected?: unknown }): number | null {
  const expected = normalizeExpectedSlots(expectedRecord(item).expectedSlots);
  const expectedEntries = Object.entries(expected).filter(([, value]) => value);
  if (expectedEntries.length === 0) return null;
  const slots = taskCardSlots(item.generationTrace?.parsedTaskCardPlan);
  const hits = expectedEntries.filter(([key, value]) => slots[key] === value).length;
  return Math.round((hits / expectedEntries.length) * 100) / 100;
}

function fallbackCorrectness(item: { generationTrace?: { recipeId?: string; taskCardConfidence?: number }; expected?: unknown }): number | null {
  const expectedFallback = expectedRecord(item).expectedFallback;
  if (expectedFallback === undefined) return null;
  const fallback = item.generationTrace?.recipeId === 'generic.intent_clarify' || (item.generationTrace?.taskCardConfidence ?? 1) < 0.4;
  return Boolean(expectedFallback) === fallback ? 1 : 0;
}

function buildSummary(rows: Array<Record<string, unknown>>): Record<string, unknown> {
  const recipeCounts = countBy(rows.map((row) => String(row.recipeId ?? '')).filter(Boolean));
  const taskCounts = countBy(rows.map((row) => String(row.taskId ?? '')).filter(Boolean));
  return {
    total: rows.length,
    taskMatchAccuracy: averageMetric(rows, 'taskMatchAccuracy'),
    recipeMatchAccuracy: averageMetric(rows, 'recipeMatchAccuracy'),
    requiredSlotRecall: averageMetric(rows, 'requiredSlotRecall'),
    slotValueAccuracy: averageMetric(rows, 'slotValueAccuracy'),
    fallbackCorrectness: averageMetric(rows, 'fallbackCorrectness'),
    recipeCompileSuccess: averageBoolean(rows, 'recipeCompileSuccess'),
    renderSuccess: averageBoolean(rows, 'renderSuccess'),
    templateDiversity: Object.keys(recipeCounts).length,
    overfitRate: rows.length === 0 ? 0 : Math.max(0, ...Object.values(recipeCounts)) / rows.length,
    taskCounts,
    recipeCounts
  };
}

function averageMetric(rows: Array<Record<string, unknown>>, key: string): number | null {
  const values = rows.map((row) => row[key]).filter((value): value is number => typeof value === 'number');
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100;
}

function averageBoolean(rows: Array<Record<string, unknown>>, key: string): number {
  if (rows.length === 0) return 0;
  return Math.round((rows.filter((row) => row[key] === true).length / rows.length) * 100) / 100;
}

function countBy(values: string[]): Record<string, number> {
  return values.reduce<Record<string, number>>((acc, value) => {
    acc[value] = (acc[value] ?? 0) + 1;
    return acc;
  }, {});
}

function expectedRecord(item: { expected?: unknown }): Record<string, unknown> {
  return item.expected && typeof item.expected === 'object' ? (item.expected as Record<string, unknown>) : {};
}

function normalizeExpectedSlots(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  return Object.fromEntries(Object.entries(input as Record<string, unknown>).map(([key, value]) => [key, String(value)]));
}

function taskCardSlots(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const slots = (input as { slots?: unknown }).slots;
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) return {};
  return Object.fromEntries(Object.entries(slots as Record<string, unknown>).map(([key, value]) => [key, String(value)]));
}

function findLocalBrowser(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
        ]
      : [];

  return candidates.find((candidate) => candidate && existsSync(candidate));
}

async function startStaticServer(): Promise<Server> {
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html does not exist. Run npm run build before evaluating.');
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1:4173');
    const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
    const requestedPath = path.resolve(distDir, `.${decodeURIComponent(pathname)}`);

    if (!requestedPath.startsWith(distDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const filePath = existsSync(requestedPath) ? requestedPath : path.join(distDir, 'index.html');
    res.writeHead(200, { 'Content-Type': contentType(filePath) });
    createReadStream(filePath).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(4173, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://127.0.0.1:4173');
      if (response.ok) {
        return server;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  throw new Error('Vite preview did not start in time.');
}

function contentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.js') return 'text/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.svg') return 'image/svg+xml';
  return 'application/octet-stream';
}
