# React Prefab 当前状态与后续实施计划

更新时间：2026-06-18

## 1. 本轮目标

将主 Prefab 渲染链路从通用 H5/A2UI 投影升级为直接使用 React 胖组件：

```text
User Prompt
  -> Qwen2.5 0.5B Orchestrator
  -> Hybrid Retriever / Validator / Gate
  -> OrchestrationPlan
  -> Tool Binding
  -> React Prefab Registry
  -> React Island Renderer
  -> 组件交互调用 /api/prefab-tools/call
```

A2UI 不参与 Prefab 主渲染链路。GLM -> A2UI 仍保留为实验对照路径。

## 2. 当前已完成

### 2.1 React Island 基础设施

已新增 `src/prefab-react/`：

- `registry.tsx`：Prefab ID 到 React 组件的注册表。
- `island-manager.tsx`：在原有 Vanilla Prompt Lab 中挂载和卸载 React Island。
- `state-store.ts`：以结果 ID、item index 和 prefab ID 组成实例 key，保留重渲染前后的局部 UI 状态。
- `use-prefab-state.ts`：React 组件访问持久状态的 hook。
- `types.ts`：React Prefab props 和 action request 类型。
- `components/shared/WidgetShell.tsx`：统一卡片外壳、按钮、状态和缺失数据展示。

`src/prefab-renderer/main.ts` 已接入 React Island：

- Vanilla 根节点更新前卸载 React roots。
- 生成结果渲染时，注册表内的 prefab 进入 React host。
- 组件 action 通过现有 `/api/prefab-tools/call` 调用本地 tool executor。
- 非 React prefab 继续走旧的确定性 H5 renderer，作为兼容路径。

### 2.2 已实现的 8 个旗舰 React Prefab

| Prefab ID | React 组件 | 当前主要交互 |
|---|---|---|
| `focus.dnd_session` | `DndSessionCard` | 开关、时长、允许来电、倒计时、确认模拟配置 |
| `weather.action_advice` | `WeatherActionCard` | 获取/刷新天气数据，显示 provider missing |
| `sports.watch_countdown` | `SportsCountdownCard` | 展示赛事与缺失时间，确认开赛时间 |
| `media.headphone_music` | `MediaHeadphoneCard` | 播放/暂停、下一首、音量 |
| `mobility.ride_hailing` | `RideHailingCard` | 车型选择、二次确认、模拟叫车准备 |
| `communication.reply_draft` | `ReplyDraftCard` | 语气选择、编辑草稿、二次确认，禁止真实发送 |
| `shopping.price_decision` | `ShoppingDecisionCard` | 生成决策预览，外部价格缺失态 |
| `time.alarm_set` | `AlarmSetCard` | 重复周期选择、二次确认、本地模拟启用态 |

组件均支持 `tiny | medium | large`，但当前视觉完成度不一致：

- `focus.dnd_session` 已按 `dnd.txt` 做了较完整的 HarmonyOS 风格交互与动效。
- 其余 7 个组件已跑通功能和基本样式，但还没有达到 DND 卡片的视觉精度和动效丰富度。

### 2.3 Tool simulation 元数据

`ToolCallResult` 已增加：

```ts
simulation: {
  enabled: true;
  state: 'preview' | 'draft' | 'confirmation' | 'simulated_complete';
  disclaimer: string;
}
```

目的：页面必须明确区分预览、草稿、确认和模拟完成，不能将本地 mock adapter 显示为真实天气、真实下单、真实发送或真实设备控制。

### 2.4 已加入测试

已存在：

- `registry.test.tsx`：8 个 prefab、3 种 size 均可渲染。
- `island-manager.test.tsx`：React Island 能挂载到稳定 host。
- `state-store.test.ts`：不同生成结果状态隔离，重挂载状态保留。
- `tool-simulation.test.ts`：DND 和回复草稿的 simulation 状态正确。
- `prefab-interactions.test.tsx`：其余 7 个组件的主交互和确认流程。

本轮最新测试结果：

```text
npm run test:react -- src/prefab-react/prefab-interactions.test.tsx
7 passed / 0 failed
```

天气按钮文案已从“获取模拟天气”改为“获取天气数据”；购物按钮已从“生成模拟对比”改为“生成决策预览”，避免把缺失数据误表述为真实结果。

## 3. 已验证结果

### 3.1 之前完成的全量回归

以下命令此前均通过：

```text
npm run build
npm run test:react
npm run prefab-lint
npm run prefab-routing-eval
npm run prefab-engine-tests
```

当时结果：

- React tests：30/30。
- Prefab routing eval：115/115 Top-1 / Top-3。
- Prefab engine tests：209 passed。
- DND 已在浏览器完成生成、挂载、开关和 tool confirmation 验证。

注意：新增 `prefab-interactions.test.tsx` 后，需要重新执行完整 `npm run test:react`，总数会增加。

### 3.2 7 条真实 Qwen 端到端调用

通过 `POST /api/generate-qwen-orchestrator-local` 顺序运行 7 条 prompt：

| 场景 | 期望 Prefab | 实际结果 | Tool | 耗时 |
|---|---|---|---|---:|
| 上海今天带伞吗 | `weather.action_advice` | 命中 | `weather.getForecast` | 19.8s |
| 生成一个世界杯观赛卡片 | `sports.watch_countdown` | 未稳定命中；本次为 `event.countdown_card` | `time.resolveCountdownTarget` | 16.5s |
| AirPods 连接后播放 Blinding Lights | `media.headphone_music` | 命中 | `media.preparePlayback` | 0.03s，疑似命中缓存/fast path |
| 帮我打车去浦东机场 | `mobility.ride_hailing` | 命中 | `mobility.prepareRideRequest` | 16.1s |
| 帮我礼貌回复老板今晚会议 | `communication.reply_draft` | 命中 | `communication.prepareReplyDraft` | 25.1s |
| 判断无线耳机是否值得买，预算 1000 元 | `shopping.price_decision` | 命中，同时多选了 media prefab | `shopping.prepareDecision` 等 | 28.9s |
| 明早 7 点叫我 | `time.alarm_set` | 命中 | `time.prepareAlarm` | 21.1s |

结论：React 组件与 tool binding 已具备跑通条件；当前主要不稳定点在 orchestrator 输出和专用 prefab 归一化，而不是 renderer。

## 4. 当前明确问题

### P0：体育专用 Prefab 被相邻通用模板覆盖

Prompt：

```text
生成一个世界杯观赛卡片
```

Hybrid Retriever 的 Top-1 可以是 `sports.watch_countdown`，但 0.5B 有时只输出 `event.countdown_card`。结果导致 React `SportsCountdownCard` 不挂载，进入旧通用 renderer。

建议规则：

```text
当 Hybrid Top-1 是专用 prefab，且：
1. top1 分数超过专用阈值；
2. 模型选择的是同 task family 的通用 prefab；
3. prompt 中存在明确 domain facet；
则 validator 将主 item 替换为专用 Top-1，并保留模型抽取 slots。
```

体育示例：

```text
sports.watch_countdown > event.countdown_card > time.countdown_card
```

不要采用全局无条件 Top-1 覆盖，否则会损害组合意图和模型有效选择。

### P0：所有 7 条 gate 都进入 GLM fallback

即使 prefab/tool 已正确，当前 `gateDecision.passed` 仍全部为 `false`，常见原因是模型自报 confidence 低于阈值。这样会破坏“高置信端侧直出”的目标。

建议将 gate 从模型自报 confidence 改为校准后的组合分数：

```text
localPass =
  validJson
  && validatorErrors.length === 0
  && specializedTop1Score >= routeThreshold
  && retrievalMargin >= marginThreshold
  && requiredSlotCoverage >= slotThreshold
  && toolBindingLegal
  && !openEnded
  && !highRiskExecution
```

模型 confidence 只作为弱特征，不应拥有一票否决权。

### P1：购物场景出现无关组合项

“判断无线耳机值不值得买”同时生成了：

- `shopping.price_decision`
- `media.headphone_music`

原因是实体“耳机”触发了 media domain，但 prompt 的任务动词明确是“判断/值得买/预算”。

建议增加 task-first 抑制：当 query task 为 `compare/decision/purchase` 时，仅凭设备实体不得追加 media prefab；只有出现“播放/暂停/音量/连接后播放”等 action 才允许 media item。

### P1：其余 7 个组件视觉完成度不足

功能已通，但和 DND 相比缺少：

- 清晰的场景视觉主题。
- 状态切换动效。
- 大中小尺寸的独立信息层级。
- 更专业的 loading/provider-missing/confirmation/simulated-complete 状态。
- 小屏内稳定尺寸和组合布局验证。

### P2：端侧推理仍为 16–29 秒

除缓存命中外，本地 0.5B 单条仍约 16–29 秒。React 渲染不是主要瓶颈。后续需单独处理：

- KV cache / 常驻 session。
- prompt manifest 压缩。
- semantic cache。
- 高置信 retriever-only fast path。
- 只在候选冲突时调用生成模型。

## 5. zcode 建议执行顺序

### Task 1：修复体育专用模板归一化

先增加回归测试，再改 validator：

```text
prompt: 生成一个世界杯观赛卡片
retriever top1: sports.watch_countdown
model selected: event.countdown_card
expected final primary: sports.watch_countdown
expected selectedTool: time.resolveCountdownTarget
```

目标文件：

- `src/orchestrator/qwen-orchestrator.ts`
- `src/prefab/prefab-engine.ts`
- `tools/prefab-engine-tests.ts` 或新增 orchestrator 单测。

### Task 2：修复购物误组合媒体卡

增加 task/action 冲突规则：

```text
购买决策 + 耳机实体 -> shopping only
播放音乐 + 耳机实体 -> media only
比较耳机并播放试听 -> shopping + media
```

### Task 3：重做 local gate 校准

输出每一项 gate 特征和阈值，至少让明显受控场景可以端侧直出：

- 天气查询。
- 闹钟。
- DND。
- 耳机播放。
- 观赛倒计时且缺时间时仍可端侧渲染缺失态。

高风险和开放式 prompt 仍必须 GLM fallback。

### Task 4：升级 Weather React Prefab

建议视觉结构：

- large：城市、天气 provider 状态、主建议、行动区、未来数据槽位。
- medium：城市 + 状态 + 主建议。
- tiny：图标 + 城市 + provider 状态。

状态：`idle -> loading -> provider_missing/ready -> refreshed`。

不要生成虚假温度、降雨概率或一周天气。

### Task 5：升级 Sports Countdown React Prefab

建议视觉结构：

- large：赛事标题、双方、目标时间、倒计时/缺失态、提醒动作。
- medium：标题、日期、提醒状态。
- tiny：赛事名 + 时间状态。

当 `targetDate` 缺失时，显示明确补充入口，不计算假倒计时。

### Task 6：升级 Media / Ride / Reply

- Media：封面占位使用 CSS 视觉，不伪造真实专辑图；播放、暂停、下一首和音量状态持久。
- Ride：起终点、车型 segmented control、两段确认；不得显示假车辆和假价格。
- Reply：可编辑草稿、语气 segmented control、确认仅生成 draft；不得显示“已发送”。

### Task 7：升级 Shopping / Alarm

- Shopping：预算与维度、数据源缺失、决策准备状态；不得使用静态 72%/58% 伪装成真实评分，建议改为未评估 skeleton 或定性标签。
- Alarm：时间、重复周期、标签、确认和模拟启用；保证切换 prompt 后状态实例隔离。

### Task 8：浏览器端到端验收

在 `http://127.0.0.1:5173/` 选择 `qwen05b_orchestrator`，逐条验证：

```text
上海今天带伞吗
生成一个世界杯观赛卡片
AirPods连接后播放Blinding Lights
帮我打车去浦东机场
帮我礼貌回复老板今晚会议
帮我判断这款无线耳机值不值得买，预算1000元
明早7点叫我
```

每条检查：

1. debug route 的 prompt、Top-K、Qwen selected、validator、gate 都更新。
2. 正确 React prefab 带 `data-prefab-ready="true"`。
3. 点击主操作后调用正确 tool。
4. confirmation/draft/provider-missing 文案准确。
5. 新 prompt 不复用上一条结果或局部 UI 状态。
6. `.phone-wrap` 不随重复生成持续下移。

## 6. 模板集合扩展计划

### Phase A：优先将高频、边界清晰的模板 React 化

建议下一批：

- `time.countdown_card`
- `event.countdown_card`
- `calendar.reminder_card`
- `checklist.preparation`
- `finance.bill_reminder`
- `home.iot_control`
- `security.account_alert`
- `travel.itinerary_summary`

选择依据：任务边界清晰、slots 可控、tool manifest 明确、可通过缺失态避免伪造数据。

### Phase B：组合型结构模板

不要为每个业务穷举一个大型 prefab。新增可组合的无业务结构组件：

- `status_header`
- `metric_strip`
- `timeline_steps`
- `selection_list`
- `comparison_rows`
- `draft_editor`
- `confirm_footer`
- `provider_missing_notice`

由 compiler 将结构组件组装成一个 React 复合卡片，业务语义通过 slots/data handles 注入。

### Phase C：长尾 Generic

仅保留少量 generic fallback：

- `generic.status_card`
- `generic.action_card`
- `generic.form_card`
- `generic.comparison_card`
- `generic.timeline_card`
- `generic.dashboard_card`
- `generic.clarify_card`

Generic 不参与高分关键词竞争，只在：

- 无专用候选；
- 专用候选分数低；
- query 开放式；
- 缺少必要 task facet；

时进入候选集。

## 7. 每个新增模板的完成定义

一个模板只有同时满足以下条件才算完成：

1. Registry metadata：intent、description、examples、domain/task/UI tags、slots、allowed tools、risk。
2. Retriever tests：正例、近邻干扰、开放式干扰、组合意图。
3. React 组件：tiny/medium/large 三种状态。
4. Tool binding：白名单 tool、参数裁剪、risk/confirmation。
5. Data policy：不伪造外部事实。
6. Interaction test：主操作、确认、状态持久化。
7. Browser smoke：真实 prompt 生成并上屏。
8. Visual QA：桌面和手机宽度无溢出、重渲染不位移。

## 8. zcode 最终验证命令

```powershell
cd $HOME\Workspace\SLM-ui
npm run build
npm run test:react
npm run prefab-lint
npm run prefab-routing-eval
npm run prefab-engine-tests
```

验收目标：

- Build exit code 0。
- React tests 全通过。
- Prefab lint 0 error。
- Routing eval 不低于当前 115/115，新增案例也需通过。
- Engine tests 全通过。
- 7 条浏览器场景均渲染到正确的 React prefab。
- 高风险动作误执行率为 0。

## 9. 注意事项

- 当前工作区有大量未提交的用户/zcode 修改，不要 reset、checkout 或覆盖无关文件。
- `src/prefab/prefab-engine.ts` 和 `src/prefab-renderer/main.ts` 是高冲突文件，修改前先读取最新版本。
- 不要移除 GLM semantic、GLM structure 和 A2UI baseline；它们仍用于对照和 fallback。
- 不要把 mock tool 的结果写成真实完成状态。
- 优先保持流程可运行，再做抽象；但路由覆盖、tool 白名单和高风险确认不可省略。
