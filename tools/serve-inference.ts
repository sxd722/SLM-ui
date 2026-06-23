import http from 'node:http';
import { arkuiRequestSchema, compareRequestSchema, generateArkUI, generateCompare } from '../src/arkui/arkui-engine';
import { loadModelConfig } from '../src/inference/config';
import { generateA2UI, generateA2UIBatch, promptInputSchema } from '../src/inference/generator';
import type { PromptInput } from '../src/inference/types';
import {
  generateHypothesisCompare,
  generateStructure,
  hypothesisCompareRequestSchema,
  structureRequestSchema
} from '../src/structure/structure-engine';
import {
  chatWithPrefabModel,
  executePrefabTool,
  generatePrefab,
  getPrefabRetrievalHealth,
  prefabChatSchema,
  prefabRequestSchema,
  prefabToolCallSchema,
  registry,
  registryHealth,
  resolveIntentPrefabIds,
  warmupPrefabRetrieval
} from '../src/prefab/prefab-engine';
import {
  generateQwenOrchestratorCompare,
  generateQwenOrchestratorFallback,
  generateQwenOrchestratorLocal,
  qwenOrchestratorFallbackRequestSchema,
  qwenOrchestratorRequestSchema
} from '../src/orchestrator/qwen-orchestrator';
import { generateModelScreen } from '../src/model-screen/model-screen-engine';
import { modelScreenRequestSchema } from '../src/model-screen/model-screen-types';

const port = Number(readArg('--port') ?? process.env.A2UI_API_PORT ?? '8787');
const configPath = readArg('--config') ?? 'config/models.json';

const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && req.url === '/api/models') {
      const config = await loadModelConfig(configPath);
      sendJson(res, 200, config);
      return;
    }

    if (req.method === 'GET' && req.url === '/api/prefabs') {
      sendJson(res, 200, { items: registry });
      return;
    }

    if (req.method === 'GET' && req.url === '/api/prefab-health') {
      sendJson(res, 200, getPrefabRetrievalHealth());
      return;
    }

    // Registry integrity + per-file load status. Surfaces silent-fallback risk:
    // if registry JSON is missing/corrupt the engine degrades to the built-in
    // set, which looks like "broken retriever" but is really a startup-path
    // problem. The `registrySource: 'fallback'` flag + `files[]` show the cause.
    if (req.method === 'GET' && req.url === '/api/registry-health') {
      sendJson(res, 200, registryHealth());
      return;
    }

    if (req.method === 'GET' && req.url === '/api/qwen-orchestrator-health') {
      sendJson(res, 200, {
        ok: true,
        endpoints: [
          '/api/generate-qwen-orchestrator-local',
          '/api/generate-qwen-orchestrator-fallback'
        ]
      });
      return;
    }

    // Read-only routing diagnostic: returns the deterministic explicit-route
    // prefab ids for a prompt plus registry health. No model invocation.
    if (req.method === 'GET' && req.url && req.url.startsWith('/api/route-probe')) {
      const url = new URL(req.url, 'http://127.0.0.1');
      const prompt = url.searchParams.get('prompt') ?? '';
      const validate = url.searchParams.get('validate') === '1';
      if (validate) {
        const { retrievePrefabs, retrievePrefabsWithEmbeddings, validateOrchestrationPlan } = await import('../src/prefab/prefab-engine');
        const candidates = url.searchParams.get('embeddings') === '1'
          ? (await retrievePrefabsWithEmbeddings(prompt, 6)).candidates
          : retrievePrefabs(prompt, 6);
        const plan = validateOrchestrationPlan({}, prompt, candidates);
        sendJson(res, 200, { prompt, routed: resolveIntentPrefabIds(prompt), candidates: candidates.map((c) => c.prefabId + ':' + c.score.toFixed(3)), planPrimary: plan.items[0]?.prefabId, planItems: plan.items.map((i) => i.prefabId) });
        return;
      }
      sendJson(res, 200, { prompt, routed: resolveIntentPrefabIds(prompt), health: registryHealth() });
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate-prefab') {
      const body = await readJsonBody(req);
      const input = prefabRequestSchema.parse(body);
      const result = await generatePrefab(
        {
          id: input.id,
          prompt: input.prompt,
          profile: input.profile
        },
        { configPath, profileName: input.profile, orchestrator: input.orchestrator, teacherTrace: input.teacherTrace }
      );
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate-arkui') {
      const body = await readJsonBody(req);
      const input = arkuiRequestSchema.parse(body);
      const result = await generateArkUI(
        {
          id: input.id,
          prompt: input.prompt,
          profile: input.profile
        },
        { configPath, profileName: input.profile }
      );
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate-compare') {
      const body = await readJsonBody(req);
      const input = compareRequestSchema.parse(body);
      const result = await generateCompare(
        {
          id: input.id,
          prompt: input.prompt,
          profile: input.profile
        },
        { configPath, profileName: input.profile }
      );
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate-structure') {
      const body = await readJsonBody(req);
      const input = structureRequestSchema.parse(body);
      const result = await generateStructure(
        {
          id: input.id,
          prompt: input.prompt,
          profile: input.profile
        },
        { configPath, profileName: input.profile }
      );
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate-hypothesis-compare') {
      const body = await readJsonBody(req);
      const input = hypothesisCompareRequestSchema.parse(body);
      const result = await generateHypothesisCompare(
        {
          id: input.id,
          prompt: input.prompt,
          profile: input.profile
        },
        { configPath, profileName: input.profile }
      );
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate-qwen-orchestrator-compare') {
      const body = await readJsonBody(req);
      const input = qwenOrchestratorRequestSchema.parse(body);
      const result = await generateQwenOrchestratorCompare(
        {
          id: input.id,
          prompt: input.prompt,
          profile: input.profile
        },
        { configPath, includeBaselines: input.includeBaselines }
      );
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate-qwen-orchestrator-local') {
      const body = await readJsonBody(req);
      const input = qwenOrchestratorRequestSchema.parse(body);
      const result = await generateQwenOrchestratorLocal(
        {
          id: input.id,
          prompt: input.prompt,
          profile: input.profile
        },
        { configPath }
      );
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate-qwen-orchestrator-fallback') {
      const body = await readJsonBody(req);
      const input = qwenOrchestratorFallbackRequestSchema.parse(body);
      const result = await generateQwenOrchestratorFallback(
        {
          id: input.id,
          prompt: input.prompt,
          selectedRoute: input.selectedRoute,
          includeA2UIBaseline: input.includeA2UIBaseline
        },
        { configPath }
      );
      sendJson(res, 200, result);
      return;
    }

    // Dual-model semantic screen: runs Qwen3.5 2B + GLM-5.1 on the same prompt
    // in parallel, records comparison / template-gap / training target to
    // data/model-screens/*.jsonl. Bypass observation layer — does NOT change the
    // final UI route. GLM failure degrades to glmScreen.status=provider_error
    // without breaking the API. May take ~60-120s (local model + cloud model).
    if (req.method === 'POST' && req.url === '/api/generate-model-screen') {
      const body = await readJsonBody(req);
      const input = modelScreenRequestSchema.parse(body);
      const result = await generateModelScreen(
        { id: input.id, prompt: input.prompt, qwenProfile: input.qwenProfile, glmProfile: input.glmProfile, persist: input.persist },
        { configPath, persist: input.persist ?? true }
      );
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/chat') {
      const body = await readJsonBody(req);
      const input = prefabChatSchema.parse(body);
      const result = await chatWithPrefabModel(input.prompt, {
        configPath,
        profileName: input.profile,
        id: input.id
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/prefab-tools/call') {
      const body = await readJsonBody(req);
      const input = prefabToolCallSchema.parse(body);
      const result = executePrefabTool({
        toolName: input.toolName as never,
        prefabId: input.prefabId,
        slots: input.slots,
        toolArgs: input.toolArgs,
        context: input.context
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate') {
      const body = await readJsonBody(req);
      const input = promptInputSchema.parse(body) as PromptInput;
      const result = await generateA2UI(
        {
          id: input.id,
          prompt: input.prompt,
          domainHint: input.domainHint,
          complexity: input.complexity,
          styleHint: input.styleHint,
          profile: input.profile
        },
        { configPath }
      );
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/generate-batch') {
      const body = (await readJsonBody(req)) as { items?: unknown[] };
      const requests = Array.isArray(body.items) ? body.items.map((item) => promptInputSchema.parse(item)) : [];
      const results = await generateA2UIBatch(requests, { configPath });
      sendJson(res, 200, { items: results });
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    sendJson(res, 400, { error: (error as Error).message });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`A2UI inference API listening on http://127.0.0.1:${port}`);
  void warmupPrefabRetrieval()
    .then((health) => {
      console.log(
        `Prefab retrieval warmup: ${health.embeddingStatus}, embeddings=${health.prefabEmbeddingCount}, elapsed=${health.warmupElapsedMs ?? 0}ms`
      );
    })
    .catch((error) => {
      console.error(`Prefab retrieval warmup failed: ${(error as Error).message}`);
    });
});

function setCors(res: http.ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function readArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}
