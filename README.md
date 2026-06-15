# SLM-ui A2UI Renderer

H5/Lit based A2UI rendering scaffold for validating `intent -> card UI` generation.

This repository implements a narrow, end-to-end, measurable pipeline: it takes JSONL evaluation cases, validates each against the A2UI v0.1 schema, renders it with a Lit-based card renderer, captures a screenshot with Playwright, computes a deterministic automatic score, and writes the results to a spreadsheet. It also ships local and remote inference runtimes (Qwen via `node-llama-cpp`, Ollama, and OpenAI-compatible APIs) so the same eval loop can score generated A2UI output, not just hand-written cases.

The first version focuses on a narrow, measurable path:

```text
JSONL case -> A2UI schema validation -> Lit card renderer -> screenshot -> automatic score -> spreadsheet
```

## Quick Start

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173`.

## JSONL Input

Each line is one evaluation case. The H5 page supports paste-in JSONL and local JSONL file upload.

```json
{"id":"weather.001","intent":"查上海明天天气","a2ui":{"version":"0.1","screen":"weather.query","startCard":"weather_form","state":{"city":"上海","date":"明天"},"cards":[]}}
```

The sample file is `data/examples.jsonl`.

## Useful Commands

```bash
npm run validate
npm run render:static
npm run evaluate
npm run generate:a2ui -- --input data/annotation-seed-20.jsonl --output data/generated/a2ui.jsonl --profile qwen15b_cpu
npm run pipeline -- --input data/annotation-seed-20.jsonl --out-dir reports/generated-runs/qwen15b --profile qwen15b_cpu
npm run serve:inference
npm run smoke
```

`npm run evaluate` validates JSONL, launches the built H5 page with Playwright, captures screenshots, computes automatic scores, and writes:

- `reports/evaluation.json`
- `reports/spreadsheets/evaluation.xlsx`
- `reports/screenshots/*.png`

`npm run serve:inference` exposes a local API at `http://127.0.0.1:8787` for the H5 Prompt Lab.

## A2UI v0.1 Renderer Coverage

Card types:

- `form`
- `summary`
- `list`
- `detail`
- `confirm`
- `success`

Action types:

- `navigate`
- `update_state`
- `select_item`
- `submit`
- `reset`

## Scoring

The initial score is intentionally simple and deterministic:

- schema and graph valid: 40 points
- all cards reachable from `startCard`: 30 points
- submit or success path reachable: 15 points
- at least one action exists: 10 points
- at least one interactive card exists: 5 points

This is enough for early regression checks. Later model-quality metrics can be added beside it without changing the renderer contract.

## Model Files

The `models/` directory is **not** tracked by git (the binaries are too large for a standard push). Download them manually into the paths expected by `config/models.json`:

| File | Expected path | Source |
| --- | --- | --- |
| Qwen2.5-0.5B-Instruct (Q4_K_M, GGUF) | `models/qwen2.5-0.5b-instruct-q4_k_m.gguf` | [Qwen2.5-0.5B-Instruct-GGUF](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF) |
| paraphrase-multilingual-MiniLM-L12-v2 (ONNX, quantized) | `models/embeddings-cache/Xenova/paraphrase-multilingual-MiniLM-L12-v2/onnx/model_quantized.onnx` | [Xenova/paraphrase-multilingual-MiniLM-L12-v2](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2) |

These are only needed when running the local inference profiles (`qwen15b_cpu`, the embeddings-based scorer). The renderer, schema validation, and screenshot-based evaluation do not require them.

## Project Structure

```text
.
├── src/                # TypeScript source
│   ├── renderer/         # Lit A2UI card renderer (H5 page)
│   ├── prefab-renderer/  # Prefab GenUI renderer entry
│   ├── arkui/            # arkui engine
│   ├── prefab/           # prefab engine
│   ├── structure/        # structure engine
│   ├── orchestrator/     # qwen orchestrator
│   ├── inference/        # runtimes: llama-cpp, ollama, openai-compatible + prompt building
│   ├── scoring/          # model-quality scorer
│   ├── evaluation/       # end-to-end evaluation runner
│   └── shared/           # a2ui types + zod validation
├── tools/              # CLI scripts (validate, evaluate, generate-a2ui, run-pipeline, ...)
├── scripts/            # PowerShell helpers (open-demo, check-prompt)
├── schemas/            # a2ui.schema.json (A2UI v0.1 JSON Schema)
├── prompts/            # system / repair / creative prompts
├── config/             # models.json — runtime profiles (keys read from env vars)
├── skills/             # a2ui-scoring skill
├── data/               # seed datasets, teacher traces, examples.jsonl
└── reports/            # evaluation outputs (gitignored)
```

## License

This project is provided as-is for research and experimentation. No specific license is attached yet.
