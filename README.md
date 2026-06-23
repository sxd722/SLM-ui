# SLM-ui GenUI Prototype

SLM-ui is a local GenUI research prototype for validating whether small local models can map user intent to useful, interactive UI with deterministic rendering and cloud-model fallbacks.

The current system is no longer only an A2UI/Lit renderer. It now contains multiple comparable generation paths:

- **Local semantic orchestration:** Qwen3.5 2B or Qwen2.5 0.5B selects prefab templates, tools, slots, and content fields.
- **Cloud semantic screen:** GLM-5.1 runs the same prefab/template selection as a teacher/critic.
- **Structure plan path:** GLM outputs business-light UI structure and data handles, then a deterministic renderer compiles it.
- **A2UI baseline:** GLM or local models can still generate A2UI v0.1 JSON for comparison.
- **React prefab renderer:** the main demo renderer uses deterministic React prefab components instead of letting models generate UI code.
- **Model screen dataset:** Qwen and GLM semantic decisions are recorded into JSONL for template gap analysis and future distillation.

The goal is not open-ended UI code generation. The core thesis is:

```text
prompt -> semantic screen/orchestrator -> prefab or structure plan -> deterministic compiler/renderer -> interactive UI
```

## Quick Start

```powershell
cd $HOME\Workspace\SLM-ui
npm install
npm run serve:inference
npm run dev
```

Open:

```text
http://127.0.0.1:5173
```

The UI talks to the local API at:

```text
http://127.0.0.1:8787
```

## Runtime Setup

### Local Models

Model binaries are not tracked by git. Put GGUF files under `models/` according to `config/models.json`.

Important profiles:

| Profile | Model path | Role |
| --- | --- | --- |
| `qwen35_2b_orchestrator` | `models/Qwen3.5-2B-Q4_K_M.gguf` | preferred local semantic screen / orchestrator |
| `qwen05b_orchestrator` | `models/qwen2.5-0.5b-instruct-q4_k_m.gguf` | smaller local baseline |
| `qwen35_2b_fast` | `models/Qwen3.5-2B-Q4_K_M.gguf` | local A2UI/raw baseline |
| `glm51_orchestrator` | cloud API | GLM semantic teacher/screen |
| `glm51_api` | cloud API | GLM A2UI / structure baseline |

Check Qwen3.5 2B can load:

```powershell
npm run check:model:qwen35
```

### Cloud API Keys

GLM and OpenAI-compatible profiles read keys from environment variables. Do not write keys into source files.

```powershell
$env:GLM_API_KEY="..."
$env:OPENAI_API_KEY="..."
```

GLM endpoint/profile configuration lives in `config/models.json`.

## Main User Flows

### Prefab GenUI Demo

Use the browser page at `http://127.0.0.1:5173`.

Recommended prompts:

```text
会议期间帮我开启1.5小时免打扰，只允许家人来电
生成一个世界杯观赛卡片
帮助我比较 Mac Studio、DGX Spark 以及 AI Max
上海今天需要带伞吗
```

The page shows the prompt lab, local Qwen semantic result, GLM semantic/structure/A2UI comparisons, React prefab phone preview, route/debug output, and model screen comparison when enabled.

### Local Qwen Orchestrator API

Run local-only Qwen screen:

```powershell
$body = @{
  id = "local.weather"
  prompt = "上海今天需要带伞吗"
  profile = "qwen35_2b_orchestrator"
} | ConvertTo-Json

Invoke-RestMethod `
  -Method Post `
  -Uri "http://127.0.0.1:8787/api/generate-qwen-orchestrator-local" `
  -ContentType "application/json" `
  -Body $body `
  -TimeoutSec 120
```

Run fallback comparison:

```powershell
$body = @{
  id = "fallback.travel"
  prompt = "我需要先打车去浦东机场乘坐飞机前往深圳，到达深圳后需要打车去宾馆"
  selectedRoute = "glm_structure"
  includeA2UIBaseline = $true
} | ConvertTo-Json

Invoke-RestMethod `
  -Method Post `
  -Uri "http://127.0.0.1:8787/api/generate-qwen-orchestrator-fallback" `
  -ContentType "application/json" `
  -Body $body `
  -TimeoutSec 180
```

### Dual Model Semantic Screen

The model screen path records Qwen vs GLM semantic understanding for the same prompt.

CLI:

```powershell
npm run model-screen -- --prompt "帮助我比较 Mac Studio、DGX Spark 以及 AI Max"
```

API:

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

Generated data:

```text
data/model-screens/model-screen-records.jsonl
data/model-screens/training-targets.jsonl
```

These files are runtime data and should not be committed.

### A2UI Evaluation Baseline

The original A2UI pipeline is still available for baseline comparison.

```powershell
npm run validate
npm run evaluate
npm run generate:a2ui -- --input data/annotation-seed-20.jsonl --output data/generated/a2ui.jsonl --profile glm51_api
npm run pipeline -- --input data/annotation-seed-20.jsonl --out-dir reports/generated-runs/glm51 --profile glm51_api
```

`npm run evaluate` writes:

```text
reports/evaluation.json
reports/spreadsheets/evaluation.xlsx
reports/screenshots/*.png
```

## Architecture

```text
Browser Prompt Lab
  -> API server (tools/serve-inference.ts)
    -> Local semantic orchestrator (Qwen3.5 2B / Qwen0.5B)
      -> hybrid retrieval + intent rules + model JSON
      -> orchestration validator
      -> tool binding + mock/simulation result
      -> React prefab renderer

    -> GLM semantic screen
      -> full registry prefab selection
      -> teacher trace
      -> validated training target

    -> GLM structure path
      -> UIStructurePlan + data handles
      -> deterministic H5 renderer

    -> A2UI baseline
      -> A2UI v0.1 JSON
      -> Lit/H5 renderer and scoring
```

Key constraints:

- Models select templates, tools, slots, fields, and structure.
- Models do not generate React, HTML, CSS, executable code, API keys, or real external facts.
- Tools are mock/simulation adapters unless explicitly replaced by real providers.
- High-risk actions use draft or confirmation state.
- Missing external data must render as missing/provider-needed state, not fabricated.

## Source Layout

```text
src/
  prefab/             prefab registry, retrieval, orchestration, validation, tool simulation
  prefab-react/       deterministic React prefab components and island mounting
  prefab-renderer/    browser demo entry, prompt lab, compare panels
  model-screen/       Qwen-vs-GLM semantic screen, comparison, JSONL training records
  content-planner/    capability-aware field/entity planning for rich prefabs
  orchestrator/       Qwen local gate and GLM fallback composition
  structure/          UIStructurePlan generation and rendering support
  arkui/              direct ArkUI JSON baseline path
  inference/          model config, llama.cpp, ollama, OpenAI-compatible runtimes
  renderer/           legacy Lit A2UI renderer
  evaluation/         screenshot/spreadsheet evaluation runner
  scoring/            deterministic and model-assisted scoring helpers
  shared/             A2UI types and validation

tools/
  serve-inference.ts          local HTTP API server
  generate-model-screen.ts    CLI for Qwen-vs-GLM screen records
  generate-a2ui.ts            A2UI generation CLI
  run-pipeline.ts             generation + evaluation pipeline
  prefab-routing-eval.ts      routing evaluation
  prefab-engine-tests.ts      prefab engine smoke tests
  check-local-model.ts        GGUF load/generation check

data/
  prefabs/             tracked prefab registry, intent rules, vocab
  eval/                tracked eval cases; generated eval results are ignored
  model-screens/       generated Qwen/GLM screen and training JSONL
  run-traces/          generated per-run traces
  generated/           generated A2UI JSONL
  teacher-traces/      teacher trace samples
```

## API Reference

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/models` | model profile config |
| `GET` | `/api/prefabs` | prefab registry |
| `GET` | `/api/registry-health` | registry JSON load status |
| `GET` | `/api/prefab-health` | embedding/retrieval health |
| `GET` | `/api/route-probe?prompt=...` | deterministic route debug |
| `POST` | `/api/generate-prefab` | single prefab generation path |
| `POST` | `/api/generate-qwen-orchestrator-local` | local Qwen semantic screen |
| `POST` | `/api/generate-qwen-orchestrator-fallback` | GLM semantic/structure/A2UI fallback |
| `POST` | `/api/generate-model-screen` | dual Qwen/GLM semantic screen and JSONL records |
| `POST` | `/api/generate-structure` | UIStructurePlan generation |
| `POST` | `/api/generate-hypothesis-compare` | semantic/template/structure comparison |
| `POST` | `/api/generate` | A2UI generation |
| `POST` | `/api/prefab-tools/call` | local mock tool execution |

## Useful Commands

```powershell
npm run dev                  # Vite browser demo
npm run serve:inference      # local API server on 8787
npm run build                # TypeScript + Vite build
npm run test:react           # Vitest suite
npm run prefab-lint          # prefab registry lint
npm run prefab-routing-eval  # routing evaluation
npm run prefab-engine-tests  # prefab engine smoke tests
npm run model-screen -- --prompt "生成一个世界杯观赛卡片"
npm run check:model:qwen35
npm run evaluate
```

## Development Documents

- `validation-plan.md` - original A2UI validation plan
- `qwen05b-orchestrator-architecture.md` - Qwen 0.5B orchestrator architecture
- `QWEN35-2B-MIGRATION-IMPLEMENTATION-PLAN.md` - Qwen3.5 2B migration plan
- `QWEN35-2B-MIGRATION-HANDOFF-2026-06-22.md` - Qwen3.5 2B handoff
- `REACT-PREFAB-HANDOFF.md` - React prefab implementation handoff
- `CONTENT-PLANNER-IMPLEMENTATION-PLAN.md` - content planner plan
- `TEMPLATE-UPGRADE-CHANGES.md` - template registry/routing upgrade notes
- `TEMPLATE-UPGRADE-REVIEW-TEST-PLAN.md` - template upgrade review and test plan
- `MODEL-SCREEN-DATA-PLAN.md` - dual-model semantic screen data plan
- `CODE-REVIEW-REPORT-2026-06-23.md` - demo-level code review
- `REMAINING-TODO.md` - remaining implementation checklist

## Git Ignore Policy

Tracked:

- source code under `src/`
- CLI/API tools under `tools/`
- configs under `config/`
- prompts under `prompts/`
- schemas under `schemas/`
- stable seed/eval datasets under `data/`
- handoff and design documents

Ignored:

- dependencies/build output: `node_modules/`, `dist/`
- reports/screenshots/spreadsheets: `reports/`
- local model binaries and embedding caches: `models/`
- generated A2UI/output traces: `data/generated/`, `data/run-traces/`
- generated model screen JSONL: `data/model-screens/*.jsonl`
- generated eval results: `data/eval/results/`
- local scratch worktrees: `work/`
- logs/env/editor/OS files

If a generated JSONL becomes a curated seed dataset, move it to a tracked dataset path such as `data/eval/` or `data/examples*.jsonl` and document its purpose.

## Current Validation Baseline

Recent demo-level checks passed:

```powershell
npm run build
npm run test:react
```

At the time of the latest review, Vitest reported 19 passing test files and 90 passing tests. Re-run the commands after any model-screen, prefab, or renderer changes.

## License

This project is provided as-is for research and experimentation. No specific license is attached yet.
