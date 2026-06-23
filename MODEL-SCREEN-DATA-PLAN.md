# 双模型 Semantic Screen 与训练数据沉淀实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有 Qwen3.5 2B 端侧 orchestrator 之外，引入 GLM-5.1 作为第二个 semantic screen，并将双模型语义理解、模板选择和训练 target 记录到固定数据集中。

**Architecture:** 保持当前生成与渲染链路不变，新增一个旁路 screen/evaluation 链路。每次 screen 同时运行 Qwen3.5 2B local orchestrator 与 GLM-5.1 full-registry semantic orchestrator，然后用确定性 comparator 生成分歧标签、模板缺口判断和可训练 target，并写入 JSONL。

**Tech Stack:** TypeScript、Zod、Node HTTP API、React/Vite、Vitest、Qwen3.5 2B GGUF、OpenAI-compatible GLM-5.1。

---

## 1. Summary

本计划实现 `prompt -> Qwen3.5 2B semantic screen + GLM-5.1 semantic screen -> comparison/template gap/training target -> JSONL`。

该能力用于：

- 识别当前 prefab/template 集合缺失的部分。
- 支撑后续补充缺失模板。
- 为后续端侧模型蒸馏或增训准备结构化训练数据。

默认策略：

- GLM-5.1 semantic screen 默认并行运行，即使 Qwen gate 高置信也运行。
- 数据形态以增训优先。
- 不改变当前最终渲染选择逻辑；screen 是观测、对照和数据采集能力。

## 2. Data Contract

### 2.1 ModelScreenRecord v0.1

落盘位置：

```text
data/model-screens/model-screen-records.jsonl
```

每行记录同一个 prompt 下的双模型结果：

```ts
interface ModelScreenRecord {
  version: 'model-screen.0.1';
  id: string;
  timestamp: string;
  prompt: string;
  qwenScreen: ModelScreenResult;
  glmScreen: ModelScreenResult;
  comparison: ModelScreenComparison;
  templateGap: TemplateGapSignal;
  trainingTarget: ModelScreenTrainingTarget;
}
```

`ModelScreenResult` 必须包含：

- `status`: `success | provider_error | parse_error | validator_fallback`
- `profile`
- `model`
- `backend`
- `elapsedMs`
- `modelElapsedMs`
- `usage`
- `intentSummary`
- `primaryPrefabId`
- `prefabIds`
- `selectedTools`
- `slots`
- `contentFieldIds`
- `normalizedFrom`
- `validatorTrace`
- `rawOutput`
- `extractedJson`
- `topCandidates`
- `queryFacets`
- `gateDecision`，仅 Qwen screen 有值
- `teacherTrace`，仅 GLM screen 有值

禁止保存：

- API key
- request headers
- env vars
- 真实外部事实
- React/HTML/UI code

### 2.2 Training Target JSONL

落盘位置：

```text
data/model-screens/training-targets.jsonl
```

每行包含：

```ts
interface ModelScreenTrainingTarget {
  version: 'training-target.0.1';
  prompt: string;
  inputManifestSummary: string;
  qwenPrediction: TrainingPrediction;
  glmTeacherPrediction: TrainingPrediction;
  validatedTarget: TrainingPrediction;
  targetSource: 'glm_validated' | 'deterministic' | 'human_needed';
  labels: string[];
}
```

训练 target 只包含端侧模型需要学习的内容：

- intent summary
- selected prefab ids
- selected tools
- slots copied from prompt
- selected content field ids
- composition mode
- confidence/gate hint

## 3. Implementation Tasks

### Task 1: Add model screen types and normalizer

**Files:**

- Create: `src/model-screen/model-screen-types.ts`
- Create: `src/model-screen/model-screen-normalizer.ts`
- Test: `src/model-screen/model-screen-normalizer.test.ts`

- [ ] Define Zod schemas for `ModelScreenRecord`, `ModelScreenResult`, `ModelScreenComparison`, `TemplateGapSignal`, and `ModelScreenTrainingTarget`.
- [ ] Implement `normalizePrefabResultToScreenResult(result, options)` to convert `PrefabGenerationResult` into `ModelScreenResult`.
- [ ] Ensure `rawOutput` and `extractedJson` are copied, but API keys, headers and env-like strings are redacted.
- [ ] Add unit tests:
  - schema accepts a valid record.
  - schema rejects missing `version`.
  - redaction removes strings matching `sk-`, `GLM_API_KEY`, `OPENAI_API_KEY`, and `Authorization`.
  - Qwen screen can include `gateDecision`.
  - GLM screen can include `teacherTrace`.

### Task 2: Add deterministic comparator and template gap detector

**Files:**

- Create: `src/model-screen/model-screen-comparator.ts`
- Test: `src/model-screen/model-screen-comparator.test.ts`

- [ ] Implement `compareModelScreens(qwenScreen, glmScreen)` returning:
  - same primary prefab
  - same selected tools
  - same slot keys
  - same content field ids
  - disagreement labels
- [ ] Implement template gap rules:
  - Qwen generic + GLM specialized -> `qwen_generic_overuse`
  - both generic + GLM has stable teacher sub-intents -> `missing_template_candidate`
  - GLM has multiple prefabs and Qwen has one -> `composition_gap`
  - different primary prefab + GLM valid -> `semantic_disagreement`
  - both failed -> `uncovered_prompt_or_provider_error`
- [ ] Return a `TemplateGapSignal` with:
  - `gapType`
  - `suggestedPrefabId`
  - `fallbackPrefabId`
  - `confidence`
  - `evidence`
- [ ] Add tests for all gap labels.

### Task 3: Add model screen runner and persistence

**Files:**

- Create: `src/model-screen/model-screen-engine.ts`
- Test: `src/model-screen/model-screen-engine.test.ts`

- [ ] Implement `generateModelScreen(request, options)`.
- [ ] Run Qwen and GLM with `Promise.allSettled`.
- [ ] Qwen call:

```ts
generatePrefab(
  { id, prompt, profile: qwenProfile },
  {
    configPath,
    profileName: qwenProfile,
    orchestrator: 'local-0.5b',
    allowCloudFallback: false,
    teacherTrace: false
  }
)
```

- [ ] GLM call:

```ts
generatePrefab(
  { id: `${id}.glm-screen`, prompt, profile: glmProfile },
  {
    configPath,
    profileName: glmProfile,
    orchestrator: 'glm51',
    fullRegistry: true,
    teacherTrace: true
  }
)
```

- [ ] If GLM fails, return a `glmScreen.status = provider_error` result and keep Qwen screen.
- [ ] If Qwen fails, return `qwenScreen.status = provider_error | parse_error` and still preserve GLM screen when available.
- [ ] Create `data/model-screens/` when `persist=true`.
- [ ] Append one JSON object per line to:
  - `model-screen-records.jsonl`
  - `training-targets.jsonl`
- [ ] Add tests:
  - GLM provider error does not fail the whole API.
  - JSONL files contain independently parseable lines.
  - `persist=false` writes nothing.
  - no API key-like string is persisted.

### Task 4: Add HTTP API endpoint

**Files:**

- Modify: `tools/serve-inference.ts`
- Test: `src/model-screen/model-screen-api.test.ts` or focused engine test if HTTP harness is not available

- [ ] Add request schema:

```ts
{
  id: string;
  prompt: string;
  qwenProfile?: string;
  glmProfile?: string;
  persist?: boolean;
}
```

- [ ] Defaults:
  - `qwenProfile = qwen35_2b_orchestrator`
  - `glmProfile = glm51_orchestrator`
  - `persist = true`
- [ ] Add route:

```text
POST /api/generate-model-screen
```

- [ ] Return:
  - `record`
  - `persistedPaths`
  - `errors`
- [ ] Ensure existing endpoints remain unchanged.

### Task 5: Add page Model Screen panel

**Files:**

- Modify: `src/prefab-renderer/main.ts`

- [ ] Add state fields:
  - `modelScreenResult`
  - `modelScreenBusy`
  - `modelScreenError`
- [ ] During local orchestrator generation, start `/api/generate-model-screen` in parallel or immediately after local result is visible.
- [ ] Render a `Model Screen` panel under Prompt Lab or within the compare section.
- [ ] Left column: Qwen3.5 2B Semantic Screen.
- [ ] Right column: GLM-5.1 Semantic Screen.
- [ ] Each column shows:
  - status
  - intent summary
  - primary prefab
  - selected tools
  - slots
  - content fields
  - model time
  - total time
  - token usage
  - raw output details
- [ ] Bottom area shows:
  - disagreement labels
  - suspected missing template
  - training target source
  - persisted JSONL paths
- [ ] Multiple prompt generations must clear previous screen state before starting a new request.

### Task 6: Add CLI smoke command

**Files:**

- Create: `tools/generate-model-screen.ts`
- Modify: `package.json`

- [ ] Add command:

```json
"model-screen": "tsx tools/generate-model-screen.ts"
```

- [ ] CLI arguments:
  - `--prompt`
  - `--id`
  - `--qwen-profile`
  - `--glm-profile`
  - `--no-persist`
- [ ] Print summary:
  - Qwen primary prefab
  - GLM primary prefab
  - labels
  - template gap
  - persisted paths
- [ ] Use this command for offline data collection when the browser is not needed.

## 4. Template Gap Rules

First version must be deterministic and cheap. Do not call a third model.

Rules:

- `qwen_generic_overuse`: Qwen primary prefab starts with `generic.` and GLM primary prefab does not.
- `missing_template_candidate`: Qwen and GLM both select generic, but GLM teacher trace has at least one concrete sub-intent or domain entity.
- `composition_gap`: GLM selected two or more prefabs, Qwen selected exactly one.
- `semantic_disagreement`: primary prefab differs and GLM validator is valid.
- `missing_prefab`: GLM teacherTrace or intent summary suggests a pattern that has no registry prefab id.
- `uncovered_prompt_or_provider_error`: both screens are invalid or provider error.

Output example:

```json
{
  "gapType": "missing_template_candidate",
  "suggestedPrefabId": "product.comparison_matrix",
  "fallbackPrefabId": "generic.comparison_card",
  "confidence": 0.72,
  "evidence": [
    "GLM selected product comparison semantics",
    "Qwen selected generic comparison"
  ]
}
```

## 5. Test Plan

### Unit Tests

Run:

```powershell
npx vitest run src/model-screen
```

Required cases:

- `ModelScreenRecord` schema valid.
- GLM provider error still returns Qwen screen.
- GLM provider error sets `glmScreen.status=provider_error`.
- Qwen generic + GLM specialized triggers `qwen_generic_overuse`.
- GLM valid target writes `training-targets.jsonl`.
- JSONL lines are independently parseable.
- API key-like strings are redacted.

### API Smoke

Run server:

```powershell
npm run serve:inference
```

Call:

```powershell
$body = @{
  id = "screen.product.compare"
  prompt = "帮助我比较 Mac Studio、DGX Spark 以及 AI Max"
  qwenProfile = "qwen35_2b_orchestrator"
  glmProfile = "glm51_orchestrator"
  persist = $true
} | ConvertTo-Json

Invoke-RestMethod `
  -Method Post `
  -Uri "http://127.0.0.1:8787/api/generate-model-screen" `
  -ContentType "application/json" `
  -Body $body `
  -TimeoutSec 180
```

Smoke prompts:

```text
帮助我比较 Mac Studio、DGX Spark 以及 AI Max
生成一个世界杯观赛卡片
会议期间帮我开启1.5小时免打扰，只允许家人来电
我需要先打车去浦东机场乘坐飞机前往深圳，到达深圳后需要打车去宾馆
帮我设计一个销售主管早会工作台
```

Expected:

- API returns `record.qwenScreen`.
- API returns `record.glmScreen` or `glmScreen.status=provider_error`.
- API returns `comparison`.
- API returns `templateGap`.
- JSONL files are appended when `persist=true`.

### Browser Verification

Open:

```text
http://127.0.0.1:5173
```

Verify:

- Qwen3.5 2B and GLM-5.1 semantic screens both appear.
- Prefab/tool/slot/content field differences are visible.
- Template gap label is visible.
- Training target source is visible.
- Final rendering behavior is not changed by screen logic.
- Repeated prompts clear previous model screen result.

### Regression

Run:

```powershell
npm run test:react
npm run build
```

Existing endpoints must still work:

- `/api/generate-qwen-orchestrator-local`
- `/api/generate-qwen-orchestrator-fallback`
- `/api/generate-prefab`
- `/api/generate-hypothesis-compare`

## 6. Acceptance Criteria

- `POST /api/generate-model-screen` returns Qwen and GLM screen records for the same prompt.
- GLM failure does not break the API or erase Qwen result.
- `model-screen-records.jsonl` and `training-targets.jsonl` are created under `data/model-screens/`.
- Training target contains only intent/template/tool/slot/field/composition data, not UI code or real external facts.
- Page shows dual semantic screen comparison and template gap signal.
- Build and relevant tests pass.

## 7. Constraints

- Do not change final UI route selection semantics in this task.
- Do not remove existing `data/run-traces/*.jsonl`; they remain historical traces.
- Do not call a third model for template gap classification.
- Do not persist API keys, headers, env vars or provider secrets.
- Do not let GLM directly execute tools or generate React/HTML.
- Keep this as PoC-quality implementation; avoid broad refactors of `prefab-engine.ts` unless necessary.
