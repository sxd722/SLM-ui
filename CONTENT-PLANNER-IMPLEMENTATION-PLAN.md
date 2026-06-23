# Capability-aware Prefab Content Planner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 Qwen 0.5B 命中 Prefab 后，根据用户目标、实体类型和 AppFunction 能力动态选择相关内容字段，并在低置信情况下使用 GLM-5.1 规划兜底。

**Architecture:** Qwen 0.5B 只提取任务、实体、显式维度和约束；AppFunction provider 提供实体解析、字段能力和数据；确定性 Content Planner 选择字段并生成 `PrefabContentPlan`。React Prefab 负责确定性交互和展示，GLM 只能从 provider 声明的字段 ID 中选择，不能生成字段值或 UI。

**Tech Stack:** TypeScript、Zod、React 19、Vitest、现有 Qwen/GLM inference runtime、现有 React Island renderer。

---

## 1. Target Flow

```text
User Prompt
  -> Qwen 0.5B IntentFrame extraction
  -> Existing Hybrid Prefab retrieval
  -> AppFunction entity/capability resolution
  -> Deterministic Content Planner
       -> local pass when confidence >= 0.75
       -> GLM-5.1 field selection fallback otherwise
  -> AppFunction data fetch
  -> ContentPlan validator
  -> React Prefab rendering
```

核心示例：

```text
用户：帮助我比较 Mac Studio、DGX Spark 以及 AI Max

Prefab：shopping.price_decision
Subjects：Mac Studio / DGX Spark / AI Max
Fields：price / compute / memory / memory_bandwidth
```

不能继续使用当前固定的“性能、预算匹配、口碑”维度。

## 2. Public Types and Interfaces

### `IntentFrame`

```ts
export interface IntentFrame {
  version: 'intent-frame.0.1';
  taskId: string;
  entities: Array<{
    mention: string;
    canonicalId?: string;
    entityType?: string;
    confidence: number;
  }>;
  userGoals: string[];
  explicitDimensions: string[];
  constraints: Record<string, string>;
}
```

### `CapabilityField`

```ts
export interface CapabilityField {
  fieldId: string;
  label: string;
  aliases: string[];
  valueType: 'number' | 'text' | 'enum';
  unit?: string;
  semanticTags: string[];
  importance: Record<string, number>;
  availability: 'available' | 'partial' | 'missing';
}
```

### `PrefabContentPlan`

```ts
export interface PrefabContentPlan {
  version: 'prefab-content.0.1';
  prefabId: string;
  taskId: string;
  subjects: Array<{
    id: string;
    label: string;
    providerId: string;
  }>;
  selectedFields: Array<{
    fieldId: string;
    displayLabel: string;
    role: 'identity' | 'primary' | 'secondary' | 'constraint' | 'status';
    reasonCode: string;
  }>;
  dataRequests: Array<{
    providerId: string;
    subjectIds: string[];
    fieldIds: string[];
  }>;
  confidence: number;
  planner: 'local-rules' | 'glm-fallback';
  missing: string[];
}
```

### AppFunction provider

```ts
export interface AppFunctionProvider {
  providerId: string;
  resolveEntities(mentions: string[]): Promise<EntityResolution[]>;
  getCapabilities(entityType: string, taskId: string): Promise<CapabilityField[]>;
  fetchData(request: ContentDataRequest): Promise<ContentDataset>;
}
```

`PrefabGenerationResult` 增加以下可选字段，保持旧 API 兼容：

```ts
contentPlans?: PrefabContentPlan[];
contentData?: ContentDataset[];
contentPlannerTrace?: ContentPlannerTrace[];
shadowEvaluation?: ContentShadowEvaluation[];
```

## 3. File Structure

新增 `src/content-planner/`，不要继续扩大 `prefab-engine.ts`：

```text
src/content-planner/
  types.ts                   # 所有公共协议和 Zod schema
  intent-frame.ts            # 0.5B 结果归一化和显式维度抽取
  appfunction-registry.ts    # provider 注册、查找和路由
  local-product-provider.ts  # 第一版本地模拟产品目录
  field-ranker.ts            # 确定性字段打分
  content-planner.ts         # 本地规划、GLM fallback、validator
  shadow-evaluator.ts        # 0.5B 字段建议评估
  *.test.ts                  # 对应单元测试
```

修改边界：

- `src/prefab/prefab-engine.ts`：生成 Prefab 后调用 Content Planner，并把结果附加到 generation result。
- `src/prefab-react/types.ts`：向 React Prefab 注入 content plan/data。
- `src/prefab-react/prefabs/ShoppingDecisionCard.tsx`：动态比较矩阵和维度编辑。
- `data/prefabs/*.json`：增加 `contentContract`。

## 4. Implementation Tasks

### Task 1: Define content planning schemas

**Files:**

- Create: `src/content-planner/types.ts`
- Create: `src/content-planner/types.test.ts`

- [ ] **Step 1: Write failing schema tests**

覆盖：

```ts
expect(intentFrameSchema.parse(validIntentFrame)).toEqual(validIntentFrame);
expect(() => contentPlanSchema.parse({
  version: 'prefab-content.0.1',
  selectedFields: [{ fieldId: 'invented_field' }]
})).toThrow();
```

测试还必须验证：空 subjects、重复 fieldId、confidence 超出 `0..1` 均被拒绝。

- [ ] **Step 2: Run RED test**

```powershell
npx vitest run src/content-planner/types.test.ts
```

预期：因 schema/module 尚不存在而失败。

- [ ] **Step 3: Implement TypeScript interfaces and Zod schemas**

Schema 必须使用上述协议版本和枚举，不允许 `passthrough()` 接收任意字段。

- [ ] **Step 4: Run GREEN test**

预期：测试全部通过。

### Task 2: Implement AppFunction registry and local product provider

**Files:**

- Create: `src/content-planner/appfunction-registry.ts`
- Create: `src/content-planner/local-product-provider.ts`
- Create: `src/content-planner/appfunction-registry.test.ts`

- [ ] **Step 1: Write failing provider tests**

测试固定验证：

```text
Mac Studio -> canonical ID local-product:mac-studio
DGX Spark  -> canonical ID local-product:dgx-spark
AI Max     -> canonical ID local-product:ai-max
entityType -> ai_workstation
```

能力字段至少包括：

```text
price, compute, memory, memory_bandwidth, power, portability
```

所有数据返回必须包含：

```ts
{
  providerId: 'local-product-catalog',
  simulation: true,
  sourceTimestamp: string
}
```

- [ ] **Step 2: Run RED test**

```powershell
npx vitest run src/content-planner/appfunction-registry.test.ts
```

- [ ] **Step 3: Implement provider registry**

Registry 只根据已解析 entity type 和 task 路由 provider，不允许模型直接指定任意函数名。

- [ ] **Step 4: Implement local product provider**

模拟值使用明显的测试 sentinel，不复制或声称是真实产品规格。UI 必须显示 simulation badge。

- [ ] **Step 5: Run GREEN test**

预期：实体、能力和 provenance 断言全部通过。

### Task 3: Extract and normalize IntentFrame

**Files:**

- Create: `src/content-planner/intent-frame.ts`
- Create: `src/content-planner/intent-frame.test.ts`
- Modify: `src/prefab/prefab-engine.ts`

- [ ] **Step 1: Write failing extraction tests**

必须覆盖：

```text
比较 Mac Studio、DGX Spark 和 AI Max
  taskId=product.compare
  entities=3
  explicitDimensions=[]

比较三者的价格、内存和功耗
  explicitDimensions=[price,memory,power]

Mac Studio 播放音乐
  taskId=media.playback，不得因实体是硬件而转成 compare
```

- [ ] **Step 2: Run RED test**

- [ ] **Step 3: Extend the local orchestrator JSON contract**

Qwen 输出增加短字段：

```json
{
  "intentFrame": {
    "taskId": "product.compare",
    "entities": ["Mac Studio", "DGX Spark", "AI Max"],
    "userGoals": [],
    "explicitDimensions": [],
    "constraints": {}
  }
}
```

Normalizer 必须使用 prompt 规则补回模型遗漏的显式产品名和维度；不能补造不存在于 prompt 的实体。

- [ ] **Step 4: Run GREEN test**

### Task 4: Implement deterministic field ranking

**Files:**

- Create: `src/content-planner/field-ranker.ts`
- Create: `src/content-planner/field-ranker.test.ts`

- [ ] **Step 1: Write failing ranking tests**

使用以下公式：

```text
fieldScore =
  1.00 * explicitDimensionMatch
+ 0.35 * taskPrior
+ 0.30 * entityTypePrior
+ 0.25 * userGoalMatch
+ 0.20 * providerCoverage
+ 0.15 * crossSubjectComparability
```

验收断言：

```ts
expect(rankFields(defaultAiComparison).slice(0, 4).map(x => x.fieldId))
  .toEqual(['price', 'compute', 'memory', 'memory_bandwidth']);

expect(rankFields(powerFocusedComparison)[0].fieldId).toBe('power');
```

- [ ] **Step 2: Run RED test**

- [ ] **Step 3: Implement ranking and tie-breaking**

Tie-break 顺序固定为：显式维度、provider coverage、importance、fieldId 字典序。

比较模板默认选 4 项，最少 3 项、最多 6 项。用户显式维度不得因默认上限被静默移除。

- [ ] **Step 4: Run GREEN test**

### Task 5: Implement local Content Planner and validator

**Files:**

- Create: `src/content-planner/content-planner.ts`
- Create: `src/content-planner/content-planner.test.ts`

- [ ] **Step 1: Write failing plan tests**

核心结果：

```ts
expect(plan.prefabId).toBe('shopping.price_decision');
expect(plan.subjects).toHaveLength(3);
expect(plan.selectedFields.map(x => x.fieldId)).toEqual([
  'price', 'compute', 'memory', 'memory_bandwidth'
]);
expect(plan.planner).toBe('local-rules');
expect(plan.confidence).toBeGreaterThanOrEqual(0.75);
```

同时测试非法 provider 字段、重复字段、少于 3 个字段和部分数据缺失。

- [ ] **Step 2: Run RED test**

- [ ] **Step 3: Implement local planner**

本地直出条件：

```text
所有关键实体已解析
至少 3 个可比较字段
字段均属于 capability manifest
provider 冲突已解决
confidence >= 0.75
```

- [ ] **Step 4: Implement validator**

Validator 删除非法 field ID、合并重复字段、保留 missing cell，并重新计算 confidence。不得使用模型返回的数据值。

- [ ] **Step 5: Run GREEN test**

### Task 6: Add constrained GLM fallback

**Files:**

- Modify: `src/content-planner/content-planner.ts`
- Create: `src/content-planner/glm-content-fallback.test.ts`

- [ ] **Step 1: Write failing fallback tests**

Fallback 条件：

- 未解析关键实体。
- 可比较字段少于 3 项。
- provider 冲突。
- 本地 confidence `< 0.75`。
- user goal 无法映射到 semantic tags。

- [ ] **Step 2: Run RED test**

- [ ] **Step 3: Implement compressed GLM request**

GLM 只接收：

```json
{
  "taskId": "product.compare",
  "entities": ["local-product:mac-studio"],
  "goalTags": ["local_ai"],
  "candidateFields": [
    {"fieldId":"memory","tags":["capacity"],"availability":"available"}
  ]
}
```

GLM 只允许返回：

```json
{
  "selectedFieldIds": ["memory"],
  "reasonCodes": {"memory":"goal_match"}
}
```

- [ ] **Step 4: Validate cloud output**

不存在于 candidate list 的字段必须删除。若校验后不足 3 项，使用本地最佳计划并显示 missing，不得再次递归调用云端。

- [ ] **Step 5: Run GREEN test**

### Task 7: Add 0.5B shadow evaluation

**Files:**

- Create: `src/content-planner/shadow-evaluator.ts`
- Create: `src/content-planner/shadow-evaluator.test.ts`

- [ ] **Step 1: Write failing metric tests**

输出指标：

```ts
{
  selectedFieldIds: string[];
  validFieldRate: number;
  precision: number;
  recall: number;
  topKOverlap: number;
  elapsedMs: number;
}
```

- [ ] **Step 2: Run RED test**

- [ ] **Step 3: Implement evaluator**

Shadow 结果只写入 trace，不改变 `selectedFields` 和 UI。

- [ ] **Step 4: Run GREEN test**

### Task 8: Connect Content Planner to generation API

**Files:**

- Modify: `src/prefab/prefab-engine.ts`
- Modify: `tools/serve-inference.ts`
- Test: `tools/prefab-engine-tests.ts`

- [ ] **Step 1: Add failing integration tests**

`generatePrefab` 返回必须包含 `contentPlans/contentData/contentPlannerTrace`。组合 Prefab 必须按 orchestration item index 对齐。

- [ ] **Step 2: Run RED integration test**

- [ ] **Step 3: Invoke Content Planner after orchestration validation**

执行顺序固定为：

```text
validate orchestration
-> resolve content contract
-> plan content
-> fetch AppFunction data
-> execute existing tool binding
```

旧 Prefab 没有 `contentContract` 时跳过内容规划，保持旧行为。

- [ ] **Step 4: Expose debug trace**

页面 API trace 中增加 IntentFrame、resolved entities、capability fields、field scores、fallback reason 和 provenance。

- [ ] **Step 5: Run GREEN integration test**

### Task 9: Upgrade ShoppingDecisionCard

**Files:**

- Modify: `src/prefab-react/types.ts`
- Modify: `src/prefab-react/prefabs/ShoppingDecisionCard.tsx`
- Modify: `src/prefab-react/prefabs/ShoppingDecisionCard.module.css`
- Test: `src/prefab-react/prefabs/ShoppingDecisionCard.test.tsx`

- [ ] **Step 1: Write failing React tests**

验证：

- 三个 subject 均显示。
- 只显示 ContentPlan 的动态字段。
- 不再固定显示“性能、预算匹配、口碑”。
- 缺失值显示“数据缺失”。
- simulation badge 可见。
- 用户可增加或删除 capability 中的维度。

- [ ] **Step 2: Run RED React test**

- [ ] **Step 3: Implement responsive comparison matrix**

Large 使用矩阵；medium 使用紧凑矩阵；tiny 只显示 subject 数量、Top-2 字段和数据状态。窄屏允许矩阵区域横向滚动，不扩大手机容器宽度。

- [ ] **Step 4: Implement dimension editor**

维度菜单只能显示 capability manifest 中的字段。用户调整保存在现有 `prefabUiStateStore`，不重新调用模型。

- [ ] **Step 5: Run GREEN React test**

### Task 10: Prove generality with three additional Prefabs

**Files:**

- Modify: `data/prefabs/registry-base.json`
- Modify: relevant React Prefab components
- Create: `src/content-planner/content-contracts.test.ts`

- [ ] **Step 1: Add failing content-contract tests**

期望：

```text
上海今天需要带伞吗
  -> precipitation, wind, feels_like

生成世界杯观赛倒计时
  -> event, target_time, participants, reminder_status

会议期间开启两小时免打扰，只允许家人来电
  -> duration, allowed_callers, confirmation_status
```

- [ ] **Step 2: Run RED tests**

- [ ] **Step 3: Add `contentContract` metadata**

每个 contract 只声明可消费的 semantic roles、字段数量和 provider requirements，不写 prompt 专用规则。

- [ ] **Step 4: Update React components to consume content plans**

没有 provider 数据时保留当前 missing/confirmation 状态，不生成天气、比分、时间或设备执行结果。

- [ ] **Step 5: Run GREEN tests**

### Task 11: Browser diagnostics and end-to-end validation

**Files:**

- Modify: `src/prefab-renderer/main.ts`

- [ ] **Step 1: Add debug sections**

页面显示：

- IntentFrame。
- Entity resolution。
- AppFunction provider/capabilities。
- Field scores。
- Local/GLM planner source。
- 0.5B shadow metrics。
- Data provenance。

- [ ] **Step 2: Run full automated verification**

```powershell
npm run build
npm run test:react
npm run prefab-lint
npm run prefab-routing-eval
npm run prefab-engine-tests
```

- [ ] **Step 3: Browser smoke at `http://127.0.0.1:5173/`**

验证以下 prompts：

```text
帮助我比较 Mac Studio、DGX Spark 以及 AI Max
比较三者的功耗和便携性
哪台更适合本地大模型
上海今天需要带伞吗
生成世界杯观赛倒计时
会议期间开启两小时免打扰，只允许家人来电
```

- [ ] **Step 4: Record metrics**

记录 local planner rate、GLM fallback rate、ContentPlan valid rate、字段准确率、shadow precision/recall、总耗时和 token。

## 5. Acceptance Criteria

- `PrefabContentPlan` schema valid rate：`100%`。
- 已知产品实体解析率：`100%`。
- 核心比较案例 Top-4 字段准确率：`100%`。
- 非法 provider 字段进入 renderer：`0`。
- 模型生成数据事实：`0`。
- 已知本地目录案例 GLM fallback rate：`0%`。
- 未知/开放场景经 GLM fallback 后 valid rate：`>=95%`。
- 比价卡片允许用户增删 provider 声明的维度。
- 天气、观赛和 DND 使用同一 Content Planner 协议跑通。
- 旧 Prefab 和 GLM/A2UI 对照路径不回归。

## 6. Defaults and Constraints

- 第一版使用正式 AppFunction 接口和本地模拟产品 provider，不接第三方网络服务。
- 模拟值必须显示 `simulation=true` 和 provider 来源。
- 本地规则规划器拥有最终决定权；0.5B 字段建议仅做 shadow 评估。
- 本地 confidence `<0.75` 或能力不足时调用 GLM-5.1。
- GLM 无权生成数据值、字段 ID、React、HTML 或任意 UI。
- 用户维度编辑不触发模型，只改变当前 React 状态。
- 首版接入比价、天气、观赛倒计时和 DND，其他 Prefab 后续按同一 `contentContract` 扩展。
- 工作区存在其他未提交修改，禁止 reset、checkout 或覆盖无关文件。
