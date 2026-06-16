# qwen05b_orchestrator 架构说明与后续路线

## 1. 当前目标

`qwen05b_orchestrator` 的目标不是让 0.5B 模型直接生成完整 UI，而是让它承担低成本的本地第一阶段：

- 识别用户意图。
- 从有限 prefab/template 集合中选择候选 UI 能力。
- 抽取显式槽位。
- 绑定允许的本地 function call。
- 在高置信场景直接渲染。
- 在低置信或复杂组合场景转交 GLM-5.1 生成更强的 semantic template、structure template 和 A2UI baseline。

因此当前架构本质是：

```text
User Prompt
  -> Local retrieval / facets / embedding Top-K
  -> Qwen2.5 0.5B Orchestrator
  -> Deterministic validator / repair / gate
  -> Local prefab render first
  -> GLM-5.1 fallback + baselines when needed
  -> H5 comparison renderer
```

## 2. 关键模块

| 模块 | 文件 | 职责 |
|---|---|---|
| 前端入口 | `src/prefab-renderer/main.ts` | Prompt Lab、两段式请求、结果合并、prefab/structure/A2UI 对照展示 |
| Qwen orchestrator API | `src/orchestrator/qwen-orchestrator.ts` | 本地 Qwen 阶段、gate 判定、GLM fallback、指标合并 |
| Prefab 引擎 | `src/prefab/prefab-engine.ts` | prefab registry、retrieval、0.5B 调用、validator、tool binding、mock tool execution |
| Structure 引擎 | `src/structure/structure-engine.ts` | GLM-5.1 生成 `UIStructurePlan` 并编译为安全 H5 render tree |
| A2UI baseline | `src/inference/generator.ts` | GLM-5.1 直接生成 A2UI JSON 作为对照 |
| HTTP 服务 | `tools/serve-inference.ts` | 暴露 `/api/generate-qwen-orchestrator-local` 与 `/api/generate-qwen-orchestrator-fallback` 等接口 |
| 模型配置 | `config/models.json` | `qwen05b_orchestrator`、`glm51_api`、`glm51_orchestrator` 等 profile |

## 3. Prompt 到最终渲染的数据流

### 3.1 前端请求阶段

用户在页面选择 `qwen05b_orchestrator` 并输入 prompt 后，前端执行两段式流程：

1. 立即调用：

```text
POST /api/generate-qwen-orchestrator-local
```

2. 本地结果返回后立即渲染 Qwen 结果，不等待 GLM。

3. 无论 Qwen 是否高置信，当前页面都会继续调用：

```text
POST /api/generate-qwen-orchestrator-fallback
```

4. fallback 返回后，页面合并显示：

- Qwen gated local result
- GLM semantic template result
- GLM structure template result
- GLM A2UI baseline

这样做的原因是：Qwen 本地结果先可见，GLM 对照后补齐，避免一次请求等待全部链路完成。

### 3.2 本地 Qwen 阶段

`generateQwenOrchestratorLocal()` 会调用 `generatePrefab()`，固定使用：

```text
profileName = qwen05b_orchestrator
orchestrator = local-0.5b
```

`generatePrefab()` 内部顺序如下：

1. `analyzeQueryFacets(prompt)`
   - 抽取 query facets，例如任务、领域、实体、时间、动作。

2. `retrievePrefabsWithEmbeddings(prompt, 8, queryFacets)`
   - 使用规则 facet、lexical、embedding 相似度召回 Top-K prefab。
   - Top-K 不是最终结果，只是限制 0.5B 的选择空间。

3. `buildOrchestratorSystemPrompt(candidates, teacherTrace)`
   - system prompt 只给候选 prefab/tool manifest 和 JSON schema。
   - 不允许模型输出 HTML、CSS、JS、React 或任意工具。

4. Qwen2.5 0.5B 输出 `OrchestrationPlan` 风格 JSON。

5. `validateOrchestrationPlan(parsed, prompt, candidates)`
   - 修复非法 prefab。
   - 修复非法 tool。
   - 用显式规则覆盖 0.5B 常见偏置。
   - 根据 prefab 的 allowed tools 重新绑定 tool。
   - 根据 item 数量补 size/layout。

6. `planFromOrchestration(orchestrationPlan)`
   - 转成前端 renderer 可直接消费的 `PrefabRenderPlan`。

7. `executePrefabTool()`
   - 执行本地 mock tool adapter。
   - 不伪造真实天气、价格、比分、车辆、付款、发送状态。
   - 缺失真实数据时返回 missing/provider 状态。

8. 返回 `PrefabGenerationResult`。

### 3.3 Validator 的关键作用

0.5B 经常会把不同 prompt 错误映射到 `weather.action_advice`。当前 validator 不是被动校验，而是有主动纠偏逻辑：

- `世界杯/观赛/比赛/苏超/NBA` 强制进入 `sports.watch_countdown`。
- `免打扰/勿扰/专注/会议` 强制进入 `focus.dnd_session`。
- “只允许家人来电”这类 DND 语境不会因为 `家人` 误触发 `care.proactive_message`。
- 如果 prefab 是 `focus.dnd_session`，最终 tool 必须是 `focus.prepareDndSession`。
- 如果 prefab 是 `sports.watch_countdown`，最终 tool 必须是 `time.resolveCountdownTarget` 或合法 sports tool。

也就是说，当前本地链路不是完全相信 0.5B；0.5B 负责 first-pass，validator 负责最终可执行性和安全边界。

### 3.4 Gate 判定

本地结果进入 `decideGate()` 后，会计算：

- intent confidence
- route confidence
- slot confidence
- overall confidence
- schema/tool 合法性
- 是否触发复杂组合、低置信或高风险条件

如果 gate 通过：

```text
selectedRoute = local_semantic
```

如果 gate 不通过，会选择：

```text
selectedRoute = glm_semantic 或 glm_structure
```

当前页面为了实验对照，即使本地 gate 通过，也会继续跑 GLM structure template 和 A2UI baseline。

### 3.5 GLM fallback 阶段

`generateQwenOrchestratorFallback()` 当前默认并行运行：

1. GLM semantic template
   - 只在 selectedRoute 为 `glm_semantic` 时执行。
   - 输出同样的 semantic prefab orchestration。

2. GLM structure template
   - 始终执行。
   - 输出 `UIStructurePlan`。
   - 更适合复杂组合 UI，例如多段出行、一张复合卡片、多数据 handle。

3. GLM A2UI baseline
   - 始终执行。
   - 作为“LLM 直接生成 A2UI JSON”的质量和 token/time 对照。

fallback 每条链路独立 settle；某条失败不会阻塞其他结果展示。

### 3.6 前端渲染

页面显示的主要区域包括：

- Qwen gated local result
- GLM semantic result
- GLM structure result
- GLM A2UI baseline
- generation route/debug
- raw output / extracted JSON / validator trace
- token/time/status 指标

Prefab 渲染时，前端优先使用后端返回的 `toolBindings`。如果没有 `toolBindings`，前端会根据 `prefabId` 重新计算合法默认 tool，避免旧 `dataHints.selectedTool` 导致 `dnd_session` 渲染为 `weather.getForecast` 这类错配。

## 4. 当前架构的优点与限制

### 优点

- 本地 0.5B 能先给出可见结果。
- 复杂场景可自动补 GLM fallback。
- validator 将模型输出限制在 prefab/tool manifest 内，避免任意工具执行。
- GLM structure 和 A2UI baseline 可以持续作为质量上限对照。
- mock tool executor 可以验证 tool binding 和 UI refresh 流程，不依赖真实外部 API。

### 限制

- 0.5B raw output 仍有明显模板偏置，尤其容易输出 weather。
- 当前显式规则覆盖仍是人工维护，开放场景覆盖不足。
- Prefab registry 的表达力决定本地链路上限。
- GLM fallback 当前会带来额外耗时和 token 消耗。
- Teacher trace 已存在，但还没有形成闭环训练数据筛选、清洗和蒸馏流程。

## 5. 后续方向一：增强端/云合作的准确性和生成速度

目标：让大部分简单或中等复杂场景本地快速完成；只有开放、低置信、高风险或复杂组合场景调用云端，并且云端只补最少必要信息。

### 5.1 建议架构

```text
Prompt
  -> Local facet + retrieval Top-K
  -> Qwen 0.5B draft plan
  -> Deterministic validator
  -> Confidence gate
      -> high confidence: local render
      -> medium confidence: cloud rerank only
      -> low confidence: cloud full structure generation
```

### 5.2 具体措施

1. 三档 gate，而不是二分 gate：
   - `high`: 直接本地渲染。
   - `medium`: 云端只做候选 rerank，不重新生成完整 UI。
   - `low`: 云端生成 `UIStructurePlan` 或 A2UI。

2. 云端最小输入：
   - 不把完整 registry 发给 GLM。
   - 只发送 Top-K prefab、Qwen draft、validator errors、missing slots。
   - 目标是减少 GLM prompt token。

3. 云端最小输出：
   - medium confidence 只输出：

```json
{
  "selectedPrefabIds": ["sports.watch_countdown"],
  "slotCorrections": {},
  "reasonCode": "sports_event_countdown"
}
```

   - 只有 low confidence 才输出完整 `UIStructurePlan`。

4. 结果缓存：
   - 对 prompt normalize 后做 local cache。
   - 缓存 retrieval Top-K、Qwen plan、GLM rerank。
   - 同类 prompt 可复用云端判断。

5. Prefab embedding 预计算：
   - prefab 文本、tags、examples 的 embedding 在服务启动时预计算。
   - prompt 侧只算一次 embedding。

6. Qwen prompt 压缩：
   - 不给长解释。
   - 只给 Top-K 的 `prefabId/title/allowedTools/requiredSlots`。
   - 禁止 examples 常驻，避免 0.5B 复读。

7. 并行但可取消：
   - 本地 Qwen 开始后，可延迟 1-2 秒启动云端 speculative fallback。
   - 如果本地高置信通过，取消云端请求。
   - 如果本地超时或低置信，云端结果接管。

### 5.3 指标

- local direct rate
- cloud rerank rate
- cloud full generation rate
- average local latency
- average cloud token cost
- end-to-end first-render latency
- final-correct prefab rate
- unsafe action execution rate

## 6. 后续方向二：扩充整体模板集合，增强表达能力

目标：不要试图用少量 semantic prefab 穷尽所有 GenUI，而是建设两层模板：

1. 业务/任务 prefab：天气、观赛、免打扰、打车、账单、消息等。
2. 无语义结构 prefab：timeline、dashboard、comparison、decision、draft-confirm、itinerary-flow 等。

### 6.1 当前应优先补齐的模板族

| 模板族 | 典型 prompt | 建议结构 |
|---|---|---|
| 事件倒计时 | 世界杯观赛、演唱会、考试、马拉松 | countdown + checklist + reminder |
| 多段行程 | 打车到机场、飞行、到达后打车 | itinerary_flow + data handles |
| 媒体播放 | 播放器、耳机音乐、播客 | media control + queue + mode |
| 通讯草稿 | 发短信、回复客户、问候父母 | draft_confirm + recipient + channel |
| 工作台 | 销售早会、运营日报、项目面板 | dashboard_summary + task list |
| 决策辅助 | 买不买、选哪个、路线选择 | decision_support + comparison |
| 风险/安全 | 改密码、付款、设备控制 | high-risk confirm + checklist |
| 智能家居 | 开空调、调灯、回家模式 | device command draft + confirmation |
| 准备清单 | 出差、考试、比赛、会议 | checklist + timeline |
| 数据监控 | 股票、比分、物流、账单 | monitoring_panel + missing data state |

### 6.2 模板设计原则

- 每个业务 prefab 都要声明：
  - `prefabId`
  - `intentId`
  - required slots
  - optional slots
  - allowed tools
  - risk level
  - examples
  - domain/task/uiIntent tags

- 每个结构 prefab 都要声明：
  - layout pattern
  - section types
  - data handle shape
  - action safety policy
  - tiny/medium/large density rules

- 不伪造真实数据：
  - 天气、票价、航班、比分、支付、车辆、真实发送状态都必须走 data handle/tool。
  - 没有 provider 时显示缺失态或待接入态。

### 6.3 推荐实现顺序

1. 把 registry 从单个 TS 文件拆成 `data/prefabs/*.json`。
2. 增加模板 lint：
   - prefabId 唯一。
   - allowed tool 合法。
   - required slots 有对应 extractor。
   - risk level 有安全策略。
3. 增加模板评测集：
   - 每个 prefab 至少 10 条 prompt。
   - 包含正例、相邻混淆、组合意图、缺槽位。
4. 增加结构模板编译器能力：
   - timeline
   - grid
   - summary plus actions
   - single compound card
5. 增加可视化模板调试页：
   - 输入 prompt。
   - 显示 Top-K、facet、embedding score、Qwen choice、validator override。

## 7. 后续方向三：使用 GLM-5.1 增训端侧模型

目标：用 GLM-5.1 作为教师模型，把开放 prompt 转成结构化监督数据，提升 0.5B 的 prefab/structure 匹配、slot 抽取和 gate 自评能力。

### 7.1 教师数据格式

当前已有 `TeacherTrace v0.1`，建议扩展为三类训练目标：

#### A. Prefab orchestration target

```json
{
  "prompt": "...",
  "inputCandidates": ["sports.watch_countdown", "time.countdown_card", "generic.timeline_card"],
  "target": {
    "intentSummary": "...",
    "items": [
      {
        "prefabId": "sports.watch_countdown",
        "slots": { "eventName": "世界杯" },
        "selectedTool": "time.resolveCountdownTarget",
        "confidence": 0.86
      }
    ]
  }
}
```

#### B. Structure plan target

```json
{
  "prompt": "...",
  "target": {
    "uiPatternId": "itinerary_flow",
    "sections": ["first_ride", "flight", "last_ride"],
    "dataHandles": ["origin", "airport", "flight", "hotel"]
  }
}
```

#### C. Gate target

```json
{
  "prompt": "...",
  "qwenDraft": "...",
  "target": {
    "passed": false,
    "route": "glm_structure",
    "reason": "multi_step_itinerary"
  }
}
```

### 7.2 数据生成流程

```text
Prompt set
  -> GLM-5.1 semantic template
  -> GLM-5.1 structure template
  -> GLM A2UI baseline
  -> Validator normalizes targets
  -> Human review / score
  -> Filter high quality rows
  -> Build SFT / preference / distillation dataset
```

### 7.3 增训策略

第一阶段不直接训练 UI 生成，而是训练更小、更稳定的任务：

1. prefab classification
   - 输入：prompt + Top-K prefab IDs。
   - 输出：selected prefab IDs。

2. slot extraction
   - 输入：prompt + selected prefab schema。
   - 输出：slots JSON。

3. tool binding
   - 输入：prompt + selected prefab allowed tools。
   - 输出：selectedTool + toolArgs。

4. gate prediction
   - 输入：prompt + local draft + validator trace。
   - 输出：local/glm_semantic/glm_structure。

5. structure pattern classification
   - 输入：prompt。
   - 输出：`uiPatternId` 和 section skeleton。

### 7.4 推荐训练路线

1. 先做无训练 baseline：
   - 规则 + embedding + 0.5B prompt。

2. 再做 LoRA/SFT：
   - 目标是短 JSON。
   - 不训练完整 UI JSON。
   - 不训练隐藏思维链。

3. 再做 DPO/偏好学习：
   - 正例：GLM + 人工标注通过。
   - 负例：0.5B weather 偏置、错误 prefab、非法 tool。

4. 最后量化为 GGUF：
   - 验证 CPU 可运行。
   - 保持输出短 JSON。

### 7.5 训练质量门槛

- raw JSON parse rate >= 95%
- prefab top-1 accuracy >= 85%
- prefab top-3 recall >= 95%
- required slot recall >= 85%
- illegal tool rate <= 1%
- gate route accuracy >= 80%
- unsafe execution rate = 0

## 8. 建议下一步

短期优先级：

1. 把显式 intent override 做成可配置规则表，而不是写死在 TS 中。
2. 建立 100-200 条 prompt 的本地回归集，覆盖天气、DND、观赛、播放器、出行、消息、付款、IoT。
3. 增加 medium-confidence cloud rerank API，避免低置信时总是跑完整 GLM generation。
4. 扩充 structure prefab，尤其是 `itinerary_flow`、`event_countdown`、`media_control`、`dashboard_summary`。
5. 打通 teacher trace 清洗脚本，把 GLM 输出转成可训练 JSONL。

中期目标：

- 本地 0.5B 不追求开放式 UI 创作。
- 本地 0.5B 只追求“正确选择结构、正确填槽、正确判断是否该上云”。
- 云端 GLM 只在必要时做高自由度组合和结构生成。

