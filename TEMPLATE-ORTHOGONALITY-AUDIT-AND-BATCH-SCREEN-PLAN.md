# 模板正交性审计与双模型批量 Screen 数据积累实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立一套离线评测系统，检查 prefab/template 设计是否正交、覆盖是否充分，并批量积累 GLM-5.1 与 `topK + Qwen3.5-2B` 在 prompt 到模板匹配上的差异数据。

**Architecture:** 优先绕过 Web UI，通过 CLI 批量读取 prompt suite，运行 deterministic routing、Qwen/GLM model screen、模板审计和差异分析，输出 JSONL/JSON/Markdown 报告。系统只产出证据和数据，不在本阶段自动修改模板 registry。

**Tech Stack:** TypeScript、Node CLI、Zod、现有 prefab registry、现有 `src/model-screen/*`、Qwen3.5 2B GGUF、OpenAI-compatible GLM-5.1。

---

## 1. Summary

目标是快速回答三类问题：

- 当前模板结构是否合理、边界是否清晰、是否足够正交。
- 当前模板集合是否能覆盖大部分实际 prompt 场景，哪些场景必须新增模板。
- GLM-5.1 与 `topK + Qwen3.5-2B` 对同一 prompt 的模板选择差异在哪里，哪些差异应该用于修检索、修模板或做端侧模型微调。

第一阶段不依赖 Web UI。产物以离线报告和 JSONL 数据为主。

## 2. Current Assets

可复用现有模块：

- `data/prefabs/registry-base.json`
- `data/prefabs/registry-additions.json`
- `data/prefabs/domain-vocab.json`
- `data/prefabs/intent-rules.json`
- `tools/prefab-routing-eval.ts`
- `src/model-screen/model-screen-engine.ts`
- `tools/generate-model-screen.ts`
- `data/model-screens/model-screen-records.jsonl`
- `data/model-screens/training-targets.jsonl`

当前 registry 约 35 个 prefab，已包含：

- 专用模板：weather、sports、DND、product comparison、shopping decision、mobility、health、communication、finance、security 等。
- 泛化模板：generic status/action/form/comparison/timeline/dashboard/clarify。
- contentContract：产品、天气、DND、体育等部分模板已具备 content field 规划能力。

## 3. Implementation Tasks

### Task 1: Add prefab audit module

**Files:**

- Create: `src/prefab-audit/prefab-audit-types.ts`
- Create: `src/prefab-audit/prefab-audit-engine.ts`
- Test: `src/prefab-audit/prefab-audit-engine.test.ts`

- [ ] 读取并合并 `registry-base.json` 与 `registry-additions.json`。
- [ ] 为每个 prefab 计算：
  - keyword set
  - example text set
  - domain/task/uiIntent tags
  - required/optional slots
  - risk level
  - contentContract completeness
- [ ] 计算 prefab pairwise overlap：
  - keyword Jaccard
  - examples char n-gram similarity
  - tag overlap
  - slot overlap
- [ ] 标记高风险重叠：
  - same domain + same task + high keyword/example overlap
  - generic 与专用模板 keyword overlap 过高
  - 相同 requiredSlots 但不同 intent 边界不清
- [ ] 计算 coverage health：
  - prefab count by domain/task/uiIntent
  - generic ratio
  - contentContract coverage ratio
  - high-risk prefab confirmation coverage
- [ ] 输出 `PrefabAuditReport`。

### Task 2: Add prefab audit CLI

**Files:**

- Create: `tools/prefab-audit.ts`
- Modify: `package.json`

- [ ] 新增命令：

```json
"prefab-audit": "tsx tools/prefab-audit.ts"
```

- [ ] 默认输出：

```text
reports/prefab-audit/audit.json
reports/prefab-audit/audit.md
```

- [ ] Markdown 报告必须包含：
  - overview score
  - top overlap pairs
  - generic overuse risks
  - missing contentContract list
  - risk/tool consistency warnings
  - suggested merge/split candidates
- [ ] CLI 支持：
  - `--out-dir`
  - `--min-overlap`

### Task 3: Create coverage prompt suite

**Files:**

- Create: `data/eval/prefab-coverage-suite.jsonl`

- [ ] 第一版创建 150-300 条 prompt。
- [ ] 每条 JSONL 结构：

```json
{
  "id": "coverage.product.001",
  "prompt": "帮助我比较 Mac Studio、DGX Spark 以及 AI Max",
  "category": "product_compare",
  "expectedBehavior": "product comparison matrix",
  "expectedPrefabIds": ["product.comparison_matrix"],
  "expectedGenericAllowed": false,
  "notes": "AI workstation comparison"
}
```

- [ ] 覆盖至少 12 类：
  - time/event/sports
  - weather/care/communication
  - mobility/travel/itinerary
  - product comparison/shopping decision
  - finance/security
  - health/focus
  - home/iot
  - utility/calculation
  - dashboard/workbench
  - form/collection
  - multi-intent composition
  - unknown/open-ended
- [ ] 包含容易混淆的近邻 prompt：
  - 比赛倒计时 vs 比赛实时比分
  - 产品规格比较 vs 购买决策
  - 旅行行程结构 vs 打车动作
  - 关怀短信 vs 天气行动建议

### Task 4: Add batch model screen runner

**Files:**

- Create: `tools/model-screen-batch.ts`
- Modify: `package.json`
- Test: `src/model-screen/model-screen-batch.test.ts`

- [ ] 新增命令：

```json
"model-screen:batch": "tsx tools/model-screen-batch.ts"
```

- [ ] CLI 参数：
  - `--input`
  - `--out-dir`
  - `--limit`
  - `--concurrency`
  - `--force`
  - `--qwen-profile`
  - `--glm-profile`
  - `--qwen-only`
  - `--glm-only`
- [ ] 默认并发为 1，避免本机 CPU 压力和 GLM 限流。
- [ ] 对每条 prompt 调用现有 `generateModelScreen()`。
- [ ] 输出：

```text
reports/model-screen-runs/<run-id>/records.jsonl
reports/model-screen-runs/<run-id>/training-targets.jsonl
reports/model-screen-runs/<run-id>/errors.jsonl
reports/model-screen-runs/<run-id>/manifest.json
```

- [ ] 支持断点续跑：
  - 如果 `records.jsonl` 中已存在同一 `id`，默认跳过。
  - `--force` 时重新运行。
- [ ] GLM 失败时写入 `errors.jsonl`，不终止 batch。

### Task 5: Add model screen analyzer

**Files:**

- Create: `src/model-screen/model-screen-analyzer.ts`
- Create: `tools/model-screen-analyze.ts`
- Modify: `package.json`
- Test: `src/model-screen/model-screen-analyzer.test.ts`

- [ ] 新增命令：

```json
"model-screen:analyze": "tsx tools/model-screen-analyze.ts"
```

- [ ] 输入：

```text
reports/model-screen-runs/<run-id>/records.jsonl
```

- [ ] 输出：

```text
summary.json
summary.md
template-gap-candidates.jsonl
finetune-candidates.jsonl
```

- [ ] 指标：
  - Qwen vs GLM primary prefab agreement rate
  - Qwen vs GLM selected tool agreement rate
  - topK contains GLM primary prefab rate
  - Qwen generic overuse rate
  - GLM generic overuse rate
  - composition gap rate
  - semantic disagreement by category
  - missing template candidate count
  - per-prefab hit distribution
  - confusion matrix
- [ ] 输出建议类型：
  - `merge_candidate`
  - `split_candidate`
  - `missing_prefab`
  - `routing_rule_gap`
  - `model_finetune_candidate`
  - `retrieval_candidate`
  - `human_label_needed`

### Task 6: Add training candidate export

**Files:**

- Create: `tools/model-screen-export-training.ts`
- Modify: `package.json`
- Test: `src/model-screen/model-screen-export-training.test.ts`

- [ ] 新增命令：

```json
"model-screen:export-training": "tsx tools/model-screen-export-training.ts"
```

- [ ] 输入：

```text
reports/model-screen-runs/<run-id>/records.jsonl
```

- [ ] 输出：

```text
data/training/qwen-orchestrator-sft.jsonl
```

- [ ] 样本类型：
  - `teacher_sft`: GLM valid，validator 通过。
  - `preference_pair`: Qwen 与 GLM 分歧，GLM 更合理。
  - `hard_negative`: topK 包含正确模板但 Qwen 选错。
- [ ] 导出内容只包含：
  - prompt
  - compact manifest/topK
  - expected intent summary
  - selected prefab ids
  - selected tools
  - copied slots
  - selected content field ids
  - composition mode
  - gate hint
- [ ] 禁止导出：
  - React/HTML/A2UI code
  - 真实外部事实
  - API key
  - 任意未注册 tool/function

## 4. Test Plan

### Focused Tests

```powershell
npx vitest run src/prefab-audit src/model-screen
```

必须覆盖：

- audit 能识别关键词/examples 高重叠模板。
- audit 能识别 generic prefab 过宽。
- batch runner 能跳过已完成 id。
- GLM provider error 写入 errors.jsonl，但不终止 batch。
- analyzer 能生成 agreement rate、confusion matrix、gap candidates。
- export training 不包含 raw secrets、headers、HTML/React。
- JSONL 每行可独立 parse。

### Dry Run

```powershell
npm run prefab-audit
npm run model-screen:batch -- --input data/eval/prefab-coverage-suite.jsonl --limit 10 --out-dir reports/model-screen-runs/smoke
npm run model-screen:analyze -- --input reports/model-screen-runs/smoke/records.jsonl
npm run model-screen:export-training -- --input reports/model-screen-runs/smoke/records.jsonl --out reports/model-screen-runs/smoke/training.jsonl
```

通过标准：

- 10 条样本全部有 record 或 error。
- GLM 限流时 batch 不崩溃。
- summary.md 可读。
- training.jsonl 不含 UI code 或 secrets。

### Full Run

```powershell
npm run prefab-audit
npm run model-screen:batch -- --input data/eval/prefab-coverage-suite.jsonl --out-dir reports/model-screen-runs/full-001
npm run model-screen:analyze -- --input reports/model-screen-runs/full-001/records.jsonl
npm run model-screen:export-training -- --input reports/model-screen-runs/full-001/records.jsonl --out data/training/qwen-orchestrator-sft.jsonl
npm run test:react
npm run build
```

## 5. Acceptance Criteria

- 产出模板正交性审计报告。
- 产出覆盖套件 `data/eval/prefab-coverage-suite.jsonl`。
- 能批量运行 Qwen/GLM model screen。
- 能从报告中区分：
  - 模板缺失
  - 检索缺失
  - Qwen 选择错误
  - generic 过载
  - 需要人工标注
- 能导出第一版可用于增训/蒸馏的数据。
- 不依赖 Web UI 完成批量测试。

## 6. Assumptions

- 第一阶段只产出证据和建议，不自动修改 registry。
- GLM-5.1 作为 teacher/critic，不直接决定线上最终渲染。
- Qwen3.5 2B + topK 是端侧候选链路主观察对象。
- 模板是否“cover 绝大部分场景”用 coverage suite、generic overuse、missing template rate 和 disagreement rate 量化。
- 批量输出默认写入 `reports/`；用于训练的 curated 数据再显式导出到 `data/training/`。
