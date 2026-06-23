# SLM-ui Remaining Work Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复 GLM semantic template 的错误成功状态，建立正确的产品比较模板，并将已完成的 Content Planner 接入 Prefab 生成与 React 渲染主链路。

**Architecture:** 保留 `Qwen 0.5B -> gate -> GLM fallback` 的分阶段流程。模型只负责意图、候选和字段选择；实体解析、字段合法性、数据获取、错误状态、安全策略和最终 React 渲染由确定性模块负责。

**Tech Stack:** TypeScript、Zod、React 19、Vitest、Vite、Qwen2.5 0.5B GGUF、OpenAI-compatible GLM API。

---

## 1. Current Status

### Completed

- [x] Prefab registry、intent rules、domain vocabulary 和 render metadata 已数据化。
- [x] Hybrid Retrieval 已接入 multilingual MiniLM embedding。
- [x] Qwen 本地优先、GLM semantic/structure/A2UI 并行对照链路已存在。
- [x] 8 个主要 Prefab 已使用 React Island 渲染，旧 H5 renderer 保留为兼容路径。
- [x] `src/content-planner/` Task 1-5 已完成：schema、AppFunction registry、本地产品 provider、IntentFrame normalizer、字段 ranker、本地 planner/validator。
- [x] Content Planner focused tests：12 tests passed。
- [x] 当前 focused Vitest：48 tests passed。
- [x] 当前 `npm run build` 通过。
- [x] 当前 routing eval：115/115 top-1、115/115 top-3；但尚未覆盖开放式产品名称比较。

### Confirmed Defects

- [ ] GLM API 返回 429 时，semantic 链路吞掉错误并返回一个看似有效的 Prefab result。
- [ ] `fullRegistry` 模式所有候选统一 `score=0.5`；模型失败后 fallback 会选择 registry 第一项，当前可能错误落到 `time.countdown_card`。
- [ ] “比较 Mac Studio、DGX Spark 和 AI Max”没有 product domain facet，当前 Top-1 是 `generic.comparison_card`。
- [ ] `Content Planner` 尚未被 `generatePrefab()` 调用，React props 也没有接收 content plan/data。
- [ ] `ShoppingDecisionCard` 仍硬编码“性能、预算匹配、口碑”，无法显示动态产品和字段。

## 2. Execution Order

```text
P0 semantic error semantics
  -> product comparison taxonomy/routing
  -> Content Planner integration
  -> React comparison matrix
  -> GLM constrained field fallback
  -> shadow evaluation/generalization
  -> browser and performance verification
```

不要并行修改 `prefab-engine.ts` 和 `prefab-renderer/main.ts` 的同一区域；这两个文件当前改动多、冲突风险高。

## 3. Remaining Tasks

### Task 1: Fix GLM Semantic Failure Semantics (P0)

**Files:**

- Modify: `src/prefab/prefab-engine.ts`
- Modify: `src/orchestrator/qwen-orchestrator.ts`
- Modify: `src/prefab-renderer/main.ts`
- Test: `src/orchestrator/glm-semantic-failure.test.ts`

- [ ] 先写 runtime stub 返回 HTTP 429 的失败测试。
- [ ] 增加明确状态：`modelSucceeded`、`modelOutputValid`、`deterministicFallbackApplied`、`providerError`。
- [ ] GLM 请求失败时 `comparison.glmSemantic.valid=false`，status 使用 `provider_error`，不能继续标记为 `fallback semantic` 成功。
- [ ] `selectedResult` 不得选择无效 semantic result；structure 有效则选 structure，否则保留 local result 并显示失败。
- [ ] 页面显示 `GLM failed · local fallback rendered`，不把 fallback UI 冒充 GLM 输出。
- [ ] 错误摘要允许显示 status code/message，但不得输出 API key 或请求头。

**Acceptance:** 模拟 429 时 semantic 列为错误态；没有任何卡片被标记成 GLM 成功生成。

### Task 2: Remove Registry-Order Fallback (P0)

**Files:**

- Modify: `src/prefab/prefab-engine.ts`
- Test: `src/prefab/prefab-engine.semantic-fallback.test.ts`

- [ ] 将候选拆成 `modelManifest` 和 `rankedFallbackCandidates`。
- [ ] `modelManifest` 可包含完整 registry，但 deterministic fallback 必须使用 Hybrid Retrieval 排序结果。
- [ ] 禁止 `fallbackOrchestrationPlan()` 在无显式 intent 时读取未排序的 `candidates[0]`。
- [ ] 为产品比较、天气、DND、观赛和完全未知 prompt 添加 registry 顺序无关测试。

**Acceptance:** 任意调整 registry JSON 顺序，fallback 结果保持不变；产品比较绝不能落到倒计时模板。

### Task 3: Introduce Product Comparison Taxonomy (P1)

**Files:**

- Modify: `data/prefabs/registry-base.json`
- Modify: `data/prefabs/intent-rules.json`
- Modify: `data/prefabs/prefab-to-pattern.json`
- Modify: `src/prefab/prefab-engine.ts`
- Modify: `data/eval/p0-prefab-routing.jsonl`

- [ ] 新增 `product.comparison_matrix`，用于两个以上同类产品的规格/能力比较。
- [ ] 保留 `shopping.price_decision`，只用于“值不值得买、预算、优惠、购买建议”。
- [ ] 保留 `generic.comparison_card`，用于方案、路线、策略等非产品比较。
- [ ] 路由优先级固定为：已解析产品实体比较 > 购买决策 > generic compare。
- [ ] “比较价格”仍属于产品比较；只有购买判断才进入 shopping decision。
- [ ] 增加至少 15 条 regression cases：AI 设备、手机、耳机、数据库方案、旅游路线和未知产品。

**Acceptance:** Mac Studio/DGX Spark/AI Max 命中 `product.comparison_matrix`；“这台耳机值不值得买”命中 `shopping.price_decision`；“比较两个部署方案”命中 generic。

### Task 4: Connect Content Planner to Prefab Generation (P1)

**Files:**

- Modify: `src/prefab/prefab-engine.ts`
- Modify: `src/content-planner/content-planner.ts`
- Modify: `tools/serve-inference.ts`
- Test: `src/content-planner/content-planner-integration.test.ts`

- [ ] 扩展 `PrefabGenerationResult`：`contentPlans`、`contentData`、`contentPlannerTrace`。
- [ ] orchestration validation 后调用 `normalizeIntentFrame()` 和 AppFunction registry。
- [ ] 仅对声明 `contentContract` 的 prefab 运行 planner；旧 prefab 保持原行为。
- [ ] 组合 prefab 的 content result 必须与 orchestration item index 对齐。
- [ ] 保留 provider provenance、simulation、missing cells 和字段评分。
- [ ] 模型结果只能选择 capability manifest 中的 field ID，不能提供数据值。

**Acceptance:** 产品比较 API 返回 3 个 subjects 和默认字段 `price/compute/memory/memory_bandwidth`；非法字段进入 renderer 的数量为 0。

### Task 5: Build Dynamic Product Comparison React Prefab (P1)

**Files:**

- Create: `src/prefab-react/prefabs/ProductComparisonCard.tsx`
- Create: `src/prefab-react/prefabs/ProductComparisonCard.module.css`
- Modify: `src/prefab-react/types.ts`
- Modify: `src/prefab-react/registry.tsx`
- Test: `src/prefab-react/prefabs/ProductComparisonCard.test.tsx`

- [ ] React props 增加可选 `contentPlan`、`contentData` 和 provenance。
- [ ] Large 渲染 subjects x fields 矩阵；medium 使用紧凑矩阵；tiny 显示对象数量、Top-2 字段和数据状态。
- [ ] 缺失单元格显示“数据缺失”；模拟 provider 显示 simulation badge。
- [ ] 增加维度编辑器，只允许选择 capability manifest 内字段，且不重新调用模型。
- [ ] `ShoppingDecisionCard` 改成购买建议卡，不再承担通用产品矩阵职责。

**Acceptance:** 三个产品及动态字段均可见；不再硬编码“性能、预算匹配、口碑”；窄屏不扩大手机容器。

### Task 6: Add Constrained GLM Content Fallback (P1)

**Files:**

- Modify: `src/content-planner/content-planner.ts`
- Test: `src/content-planner/glm-content-fallback.test.ts`

- [ ] 本地 confidence `<0.75`、实体未完全解析、字段少于 3 个或 provider 冲突时才调用 GLM。
- [ ] GLM 输入只包含 task、canonical entities、goal tags 和 candidate field manifest。
- [ ] GLM 输出只允许 `selectedFieldIds` 和 `reasonCodes`。
- [ ] 删除不在 candidate manifest 中的 field ID；不足 3 项时用本地 ranked fields 补齐。
- [ ] GLM 失败只影响 planner source/status，不得丢失本地可渲染结果。

**Acceptance:** 云端不能生成规格值、任意字段或 UI；fallback 后 ContentPlan schema valid rate 为 100%。

### Task 7: Add 0.5B Shadow Evaluation (P2)

**Files:**

- Create: `src/content-planner/shadow-evaluator.ts`
- Test: `src/content-planner/shadow-evaluator.test.ts`
- Modify: `src/prefab-renderer/main.ts`

- [ ] 记录 0.5B 建议字段，不改变正式 UI。
- [ ] 输出 `validFieldRate`、precision、recall、topK overlap 和 elapsedMs。
- [ ] 页面 debug 展示 local planner、Qwen shadow 和 GLM fallback 的差异。

**Acceptance:** shadow 失败不影响生成；每条产品比较结果可追踪 0.5B 的字段选择质量。

### Task 8: Prove Generality Beyond Product Comparison (P2)

**Files:**

- Modify: `data/prefabs/registry-base.json`
- Modify: relevant React prefab components
- Test: `src/content-planner/content-contracts.test.ts`

- [ ] Weather contract：`precipitation/wind/feels_like`。
- [ ] Sports countdown contract：`event/target_time/participants/reminder_status`。
- [ ] DND contract：`duration/allowed_callers/confirmation_status`。
- [ ] 无 provider 数据时保持 missing/confirmation 状态，不伪造天气、赛程或设备执行结果。

**Acceptance:** 同一 Content Planner 协议至少跑通产品、天气、体育和 DND 四个领域。

### Task 9: End-to-End Diagnostics and Evaluation (P2)

**Files:**

- Modify: `src/prefab-renderer/main.ts`
- Modify: `tools/prefab-engine-tests.ts`
- Modify: `tools/prefab-routing-eval.ts`

- [ ] Debug 面板显示 IntentFrame、entity resolution、Top-K、最终 prefab 来源、field scores、provider、fallback reason 和 provenance。
- [ ] 区分 `glm-selected`、`hybrid-retriever`、`intent-rule`、`safe-fallback`。
- [ ] 增加真实 `generatePrefab()` 端到端评测，不只测 router top-1。
- [ ] 记录 local first-render、GLM time/token、ContentPlan valid rate、字段准确率和 fallback rate。
- [ ] 浏览器验证重复生成不残留上一条 result/state，`.phone-wrap` 不持续下移。

## 4. Verification Commands

每个任务先运行 focused test，最终统一运行：

```powershell
cd $HOME\Workspace\SLM-ui
npx vitest run src/content-planner src/orchestrator src/prefab-react
npm run prefab-lint
npm run prefab-routing-eval
npm run prefab-engine-tests
npm run build
```

浏览器 smoke prompts：

```text
帮助我比较 Mac Studio、DGX Spark 以及 AI Max
比较三者的功耗和便携性
这台耳机值不值得买
比较两个部署方案
上海今天需要带伞吗
生成世界杯观赛倒计时
会议期间开启两小时免打扰，只允许家人来电
```

## 5. Final Acceptance Criteria

- [ ] GLM 429/超时/JSON 错误不会显示为成功生成。
- [ ] Deterministic fallback 与 registry 顺序无关。
- [ ] 产品比较、购买决策和 generic comparison 三类路由边界清晰。
- [ ] `PrefabContentPlan` schema valid rate 为 100%。
- [ ] 已知产品实体解析率为 100%，核心默认字段 Top-4 准确。
- [ ] 模型生成外部事实的数量为 0，高风险动作误执行率为 0。
- [ ] 本地已知案例不调用 GLM；开放案例仅传压缩后的 candidate manifest。
- [ ] React 比较矩阵支持 tiny/medium/large、缺失态和 simulation provenance。
- [ ] Build、lint、routing、engine、React tests 全部通过。

## 6. Constraints

- 不删除 GLM semantic、GLM structure 或 A2UI baseline；它们仍是对照和 fallback。
- 不把 mock/simulation 显示为真实价格、真实天气、真实发送或真实执行。
- 不允许 GLM 或 Qwen 直接生成 React、HTML、数据值或任意 function name。
- 当前工作区有其他未提交修改；禁止 reset、checkout 或覆盖无关文件。
- 修改 `src/prefab/prefab-engine.ts`、`src/prefab-renderer/main.ts` 前必须读取最新版本。
