# MLP 多头端侧 Router 训练飞轮实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 训练一个轻量 MLP 多头模型，用于替代当前 `topK + Qwen3.5-2B` 的端侧语义匹配链路，输出匹配模板、置信度、数据槽位和系统能力/tool 链接。

**Architecture:** 使用 model-screen/training-target 数据构建监督数据集，训练本地轻量 MLP/linear baseline，多头输出 prefab/tool/slot/content-field/composition/OOD，再由 deterministic compiler 转为现有 `OrchestrationPlan`。低置信或 OOD 仍 fallback 到 GLM 或现有 Qwen path，形成持续采样、标注、训练、评测、上线的飞轮。

**Tech Stack:** TypeScript runtime、Node CLI、Python CPU training、scikit-learn or PyTorch、JSON model export、现有 prefab registry、现有 content-planner、现有 model-screen 数据。

---

## 1. Summary

MLP router 的定位：

- 不生成 UI。
- 不生成自然语言 JSON。
- 不直接执行 tool。
- 只做多头分类与轻量 slot present 预测。
- slot value 仍由现有规则从 prompt 中抽取。
- deterministic validator/renderer 继续负责安全、tool 合法性、fallback、渲染。

替代目标：

```text
prompt -> topK + Qwen3.5-2B -> orchestration
```

变为：

```text
prompt -> feature extractor -> MLP router -> deterministic orchestration compiler
```

## 2. MLP Output Contract

新增 `MLPRouterPrediction v0.1`：

```ts
interface MLPRouterPrediction {
  version: 'mlp-router.0.1';
  primaryPrefabId: string;
  prefabScores: Array<{ prefabId: string; score: number }>;
  toolScores: Array<{ toolName: string; score: number }>;
  slotPredictions: Array<{ slotKey: string; present: boolean; score: number; value?: string }>;
  contentFieldScores: Array<{ fieldId: string; score: number }>;
  compositionMode: 'single' | 'stack' | 'sequence';
  confidence: number;
  needsFallback: boolean;
}
```

多头输出：

- `prefab_head`: 模板分类/top-k。
- `tool_head`: 系统能力/tool 多标签分类。
- `slot_head`: slot key present 多标签分类。
- `content_field_head`: content field 多标签分类。
- `composition_head`: single/stack/sequence。
- `ood_head`: 是否 fallback。

## 3. Feature Design

第一版输入特征避免依赖大模型：

- 字符 n-gram hashing。
- 关键词/facet 命中。
- domain/task/uiIntent tags。
- prompt 长度。
- 数字、时间、日期、地点、金额、人名、产品名模式。
- 当前 hybrid retriever top-k prefab ids/scores。
- 可选 MiniLM embedding dense feature，但默认可关闭。

第一版 slot value 仍由规则抽取器填充，MLP 只预测 slot key 是否存在/重要。

## 4. Implementation Tasks

### Task 1: Add MLP router types

**Files:**

- Create: `src/mlp-router/mlp-router-types.ts`
- Test: `src/mlp-router/mlp-router-types.test.ts`

- [ ] 定义 `MLPRouterPrediction`。
- [ ] 定义 `MLPFeatureVector`。
- [ ] 定义 `MLPTrainingExample`。
- [ ] 定义 `MLPEvaluationReport`。
- [ ] 用 Zod 校验：
  - prefab id 必须是 registry 中已知 id。
  - tool name 必须是已知 tool。
  - score 必须在 `[0, 1]`。
  - composition mode 只允许 `single/stack/sequence`。

### Task 2: Add feature extractor

**Files:**

- Create: `src/mlp-router/feature-extractor.ts`
- Test: `src/mlp-router/feature-extractor.test.ts`

- [ ] 输入 prompt 和 optional topK retrieval result。
- [ ] 输出稳定 feature vector。
- [ ] 特征包含：
  - hashed char n-gram vector。
  - regex feature flags。
  - domain/task/uiIntent facet flags。
  - topK prefab id one-hot/hash。
  - topK score numeric features。
- [ ] 同一 prompt 输出必须 deterministic。
- [ ] 不保存或输出 API key-like strings。

### Task 3: Build dataset from model-screen training targets

**Files:**

- Create: `tools/mlp-build-dataset.ts`
- Modify: `package.json`
- Test: `src/mlp-router/mlp-dataset-builder.test.ts`

- [ ] 新增命令：

```json
"mlp:build-dataset": "tsx tools/mlp-build-dataset.ts"
```

- [ ] 输入：

```text
data/model-screens/training-targets.jsonl
reports/model-screen-runs/*/training-targets.jsonl
data/annotations/*.jsonl
```

- [ ] 输出：

```text
data/mlp-router/dataset.jsonl
data/mlp-router/label-map.json
```

- [ ] 样本筛选：
  - `targetSource=glm_validated`：teacher 正样本。
  - `targetSource=deterministic`：高置信一致样本。
  - `targetSource=human_needed`：默认排除，除非人工标注覆盖。
- [ ] label heads：
  - prefab labels
  - tool labels
  - slot labels
  - content field labels
  - composition label
  - fallback/OOD label

### Task 4: Add Python training script

**Files:**

- Create: `mlp_router/train_mlp_router.py`
- Create: `mlp_router/evaluate_mlp_router.py`
- Modify: `package.json`

- [ ] 新增命令：

```json
"mlp:train": "python mlp_router/train_mlp_router.py",
"mlp:evaluate": "python mlp_router/evaluate_mlp_router.py"
```

- [ ] 第一版训练两个模型：
  - linear baseline
  - MLP classifier
- [ ] 训练任务：
  - prefab multi-class/top-k
  - tool multi-label
  - slot multi-label
  - content field multi-label
  - composition multi-class
  - OOD/fallback binary
- [ ] 导出：

```text
models/mlp-router/latest/model.json
models/mlp-router/latest/label-map.json
models/mlp-router/latest/metrics.json
```

- [ ] 模型目录继续使用 `models/`，默认 gitignored。

### Task 5: Add TypeScript MLP runtime

**Files:**

- Create: `src/mlp-router/mlp-router-runtime.ts`
- Create: `src/mlp-router/prediction-to-orchestration.ts`
- Test: `src/mlp-router/mlp-router-runtime.test.ts`

- [ ] 读取 `models/mlp-router/latest/model.json`。
- [ ] 对 prompt 调用 feature extractor。
- [ ] 输出 `MLPRouterPrediction`。
- [ ] 将 prediction 转为现有 `OrchestrationPlan`。
- [ ] 使用已有 validator 校验 prefab/tool 合法性。
- [ ] slot value 由现有规则抽取器或 prefab normalizer 填充。
- [ ] 低置信/ood 输出 `needsFallback=true`。

### Task 6: Integrate MLP profile

**Files:**

- Modify: `config/models.json`
- Modify: `src/inference/config.ts`
- Modify: `src/prefab/prefab-engine.ts`
- Modify: `src/prefab-renderer/main.ts`

- [ ] 新增 profile：

```json
"mlp_router": {
  "runtime": "local-mlp",
  "role": "orchestrator",
  "modelPath": "models/mlp-router/latest/model.json",
  "description": "Local MLP multi-head router for prefab/tool/slot/content-field selection."
}
```

- [ ] `generatePrefab()` 支持 `mlp_router` profile。
- [ ] 页面下拉增加：
  - `mlp_router`
  - `qwen35_2b_orchestrator`
  - `glm51_orchestrator`
- [ ] Debug 面板展示：
  - prefabScores
  - toolScores
  - slotPredictions
  - contentFieldScores
  - confidence
  - fallback reason

### Task 7: Add MLP evaluation and flywheel reports

**Files:**

- Create: `tools/mlp-evaluate.ts` or extend Python evaluator output
- Test: `src/mlp-router/mlp-evaluate.test.ts`

- [ ] 指标：
  - prefab top-1 accuracy
  - prefab top-3 recall
  - tool binding accuracy
  - slot present F1
  - content field F1
  - composition accuracy
  - fallback precision/recall
  - generic overuse rate
  - missing-template false negative rate
  - latency P50/P95
- [ ] 输出：

```text
reports/mlp-router/latest/evaluation.json
reports/mlp-router/latest/evaluation.md
reports/mlp-router/latest/hard-cases.jsonl
```

- [ ] hard cases 自动进入：

```text
data/annotations/mlp-hard-cases.jsonl
```

## 5. Runtime Policy

MLP 使用策略：

- `confidence >= 0.75` 且 primary prefab 非 generic：直接使用 MLP。
- `0.55 <= confidence < 0.75`：使用 MLP top-1/top-3，但标记 low-confidence。
- `< 0.55` 或 `needsFallback=true`：fallback 到 GLM semantic screen。
- MLP primary 与 hybrid retriever top-1 强冲突且 margin 低：fallback 到 GLM。
- 高风险工具仍由 deterministic validator 强制 confirmation。

## 6. Test Plan

### Unit Tests

```powershell
npx vitest run src/mlp-router
```

必须覆盖：

- Feature extractor 对同一 prompt 输出稳定。
- 模板标签映射与 registry 同步。
- 新增 prefab 后 label map 可重建。
- MLP prediction 可转成合法 `OrchestrationPlan`。
- 非法 tool/prefab 被 validator 修复或 fallback。
- Slot value 只来自 prompt 规则抽取，不由 MLP 编造。
- OOD/低置信 prompt 会 fallback。

### Offline Smoke

```powershell
npm run mlp:build-dataset -- --input data/model-screens/training-targets.jsonl --out data/mlp-router/dataset.jsonl
npm run mlp:train -- --dataset data/mlp-router/dataset.jsonl --out models/mlp-router/latest
npm run mlp:evaluate -- --dataset data/mlp-router/dataset.jsonl --model models/mlp-router/latest
```

Smoke prompts：

```text
帮助我比较 Mac Studio、DGX Spark 以及 AI Max
生成一个世界杯观赛卡片
会议期间帮我开启1.5小时免打扰，只允许家人来电
上海今天需要带伞吗
帮我设计一个销售主管早会工作台
```

期望：

- 已知模板场景 MLP 直接命中。
- 开放式工作台 fallback。
- 产品比较输出 content field scores。
- DND 输出 `focus.dnd_session + focus.prepareDndSession`。
- 体育观赛不落到 weather。
- 推理耗时明显低于 Qwen3.5 2B。

### Integration

```powershell
npm run test:react
npm run build
```

页面验证：

- `mlp_router` profile 可直接渲染 React prefab。
- Debug 面板显示 MLP scores。
- 低置信 prompt fallback 到 GLM。
- model-screen 数据记录兼容 MLP 采样。

## 7. Acceptance Criteria

- MLP 可从现有 model-screen training targets 构建数据集。
- MLP 可训练并导出本地模型文件。
- TypeScript runtime 可加载模型并输出合法 prediction。
- MLP prediction 可转成现有 `OrchestrationPlan`。
- `mlp_router` 可作为页面和 API profile 使用。
- 高风险动作误执行率为 0。
- 本地 MLP 推理 P95 小于 20ms CPU。
- 已知场景 prefab top-1 初始目标不低于 80%，top-3 recall 不低于 93%。
- 低置信/OOD 场景能 fallback。

## 8. Assumptions

- 第一版 MLP 不做 token-level slot extraction；slot value 仍由规则抽取。
- 第一版不追求覆盖所有开放 prompt；fallback 是设计的一部分。
- 训练数据优先来自 GLM validated target 和人工修正样本，不盲目信任 Qwen 错误结果。
- MLP 模型文件放在 `models/mlp-router/`，默认 gitignored。
- 如果复杂组合能力不足，先支持最多 3 个 prefab 的 multi-label composition，再由 compiler 排序和布局。
