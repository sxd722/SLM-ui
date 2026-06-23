# Code Review Report - Demo/PoC 阶段

日期：2026-06-23

项目：`C:\Users\bluez\Workspace\SLM-ui`

## Review 范围

本次 review 只做 demo/PoC 级别检查，重点确认：

- 当前实现是否能构建和测试通过。
- Qwen3.5 2B / Qwen0.5B orchestrator、GLM fallback、prefab renderer 的核心链路是否存在明显逻辑风险。
- React prefab / fancy DND / content planner 相关改动是否有影响 demo 展示的高优先级问题。
- 哪些技术债可以先接受，哪些需要在下一轮优先修复。

本次没有做产品级别的安全、性能、完整测试覆盖审计。

## 验证结果

已在实际项目目录 `C:\Users\bluez\Workspace\SLM-ui` 执行：

```powershell
npm run build
npm run test:react
```

结果：

- `npm run build` 通过。
- `npm run test:react` 通过。
- Vitest 结果：`19 passed` test files，`90 passed` tests。

结论：当前代码不是阻塞状态，可以继续作为 PoC 往前推进。

## 主要发现

### 1. DND fancy 样式可能被错误限制在移动端 media query 内

文件：

- `src/prefab-renderer/main.ts`

位置：

- `@media (max-width: 960px)` 附近
- DND 样式 `.dnd-widget` / `.dnd-bg-*` / `.dnd-switch` 等定义之后

问题：

`@media (max-width: 960px)` 的 block 看起来没有在 chatbox/mobile layout 规则后及时闭合，后续 HarmonyOS DND widget 样式可能都被包进了移动端 media query。

影响：

- 桌面 5173 页面可能无法看到预期的 fancy DND 卡片效果。
- 构建不会失败，因为 CSS 语法仍然合法，但视觉效果会与预期不一致。

建议：

- 将 `@media (max-width: 960px)` 只包住移动端布局规则。
- 将 DND widget 样式移到全局层级。
- 修复后用浏览器验证桌面和窄屏两种 viewport。

优先级：P1。

### 2. DND 倒计时 timer 绑定在全局 render lifecycle 中，存在 interval 泄漏风险

文件：

- `src/prefab-renderer/main.ts`

位置：

- `bindEvents()` 中的 DND card binding
- `setInterval` live countdown 逻辑

问题：

当前 `render()` 会：

1. `unmountReactPrefabIslands()`
2. `resetReactPrefabFrame()`
3. `root.innerHTML = ...`
4. `bindEvents()`
5. `mountReactPrefabIslands(root!)`

DND 卡片的倒计时 interval 绑定在 DOM event closure 中。页面任何状态更新都会重建 DOM，但旧 interval 没有全局清理。

影响：

- 开启倒计时后，如果页面发生重新 render，旧 interval 可能继续操作 detached DOM。
- 可能出现多个 interval 同时运行、倒计时跳动异常、状态丢失。
- PoC 展示时不一定马上暴露，但连续操作时风险较高。

建议：

- 短期：维护 `dndCountdownTimers` 全局集合，在 `render()` 前清理。
- 中期：把 DND fancy card 完全迁移到 React prefab 内部，用 `useEffect` 管理 timer lifecycle。
- 状态如 `active / duration / allowed / remainingSeconds` 不应只存在 DOM dataset 中。

优先级：P1。

### 3. Gate 层的 tool binding 判断语义不够严格

文件：

- `src/orchestrator/qwen-orchestrator.ts`

位置：

- `decideGate()`
- `toolBindingLegal`

问题：

Gate 层目前只判断：

```ts
primary.selectedTool !== 'generic.prepareCard'
```

这不能严格证明 tool 属于该 prefab 的 allowed tools。底层 `validateOrchestrationTrace()` 已经会校验 `allowedToolsForPrefab(item.prefabId).includes(item.selectedTool)`，所以当前不是立即漏洞，但 gate 自身语义不完整。

影响：

- 如果未来 validator 逻辑调整，gate 可能放过非法 tool binding。
- debug 中 `tool_binding_legal` 的含义和实际校验强度不一致。

建议：

- 在 gate 层直接复用 `allowedToolsForPrefab(primary.prefabId).includes(primary.selectedTool)`。
- 增加一个 unit test：`weather.action_advice + focus.prepareDndSession` 必须 fallback。

优先级：P2。

### 4. Prefab registry 使用 `process.cwd()`，启动目录变化时可能静默 fallback

文件：

- `src/prefab/prefab-engine.ts`

位置：

- `prefabsDataDir = path.resolve(process.cwd(), 'data', 'prefabs')`
- `readPrefabsJson()`
- `registryHealth()`

问题：

registry 从 `process.cwd()/data/prefabs` 读取。当前从项目根启动服务时正常，但如果从其他目录启动、测试脚本切 cwd、或未来打包运行，可能读不到 JSON registry，然后静默走 fallback。

影响：

- 模板扩展失效，但页面可能仍然“能跑”，容易误判模型或匹配逻辑有问题。
- 多 agent 协作时，如果启动目录不同，结果可能不一致。

建议：

- 引入统一 project root resolver。
- 在 `/api/models` 或 debug panel 暴露 `registryHealth()`。
- 如果 registry JSON 缺失，至少在 console/API trace 中明确提示。

优先级：P2。

### 5. 工作树中存在疑似误生成文件

项目根目录存在未跟踪文件：

- `nul`
- `l.trim())[0])`
- `_hw_check.ps1`

影响：

- 对 PoC 运行影响不大。
- 但会干扰后续 agent 判断真实变更范围。

建议：

- 确认来源。
- 如果不是刻意保留，删除或加入 handoff 文档说明。

优先级：P3。

## 当前可接受的 PoC 技术债

以下问题在当前阶段可以接受，不建议立刻投入过多重构：

- `src/prefab/prefab-engine.ts` 过大，混合了 registry、retriever、prompt、validator、tool mock、content planning。
- `src/prefab-renderer/main.ts` 仍然是字符串模板 + React island 的混合渲染方式。
- `fullRegistry` 模式让 GLM 看完整 prefab registry，token 会增加，但作为质量对照链路可以接受。
- `appendRunTrace()` 是 fire-and-forget 写 JSONL，没有强一致性保证；当前用于训练数据采样可以接受。
- `ToolCallResult.simulation` 目前仍是 mock/simulation 能力，符合 PoC “不接真实外部 API”的边界。

## 正向观察

- 构建和测试均通过，说明当前实现没有明显 TypeScript / Vite / Vitest 层面的硬错误。
- `validateOrchestrationTrace()` 已经包含 prefab/tool 合法性校验。
- Qwen3.5 profile 已经接入 `config/models.json`，并通过 `resolveLocalOrchestratorProfile()` 替代硬编码 0.5B。
- `allowCloudFallback: false` 已用于 local-only 阶段，符合“先本地可见，再 fallback”的目标。
- content planner 和 React prefab 的测试覆盖已经开始建立，尤其是 ProductComparisonCard / registry / interactions 相关测试。

## 建议下一步修复顺序

1. 修复 DND CSS media query 范围。
2. 修复 DND interval lifecycle，至少先全局清理 timer。
3. 强化 gate 的 allowed tool 校验，并补测试。
4. 在 debug/API 中暴露 `registryHealth()`，避免 registry 读取失败时静默 fallback。
5. 清理项目根目录误生成文件。
6. 跑三个手动 smoke case，截图记录。

## 建议 Smoke Cases

### Case 1：DND fancy card

Prompt：

```text
会议期间帮我开启1.5小时免打扰，只允许家人来电
```

期望：

- 命中 `focus.dnd_session`。
- 使用 `focus.prepareDndSession`。
- 展示 fancy DND card。
- 开关、时长、允许联系人设置可交互。
- 桌面 viewport 下样式正常。

### Case 2：体育观赛

Prompt：

```text
生成一个世界杯观赛卡片
```

期望：

- 本地检索不再错误吸到 `weather.action_advice`。
- 优先命中 `sports.watch_countdown` 或 `sports.live_companion`。
- 若本地 gate 不通过，应 fallback 到 GLM semantic/structure。

### Case 3：开放产品比较

Prompt：

```text
帮助我比较 mac studio、dgx spark 以及 ai max
```

期望：

- 命中产品/购物/比较类 prefab，而不是 generic comparison。
- content planner 能选择更贴近产品比较的字段：价格、算力、内存、带宽等。
- 没有真实数据源时显示缺失态，不伪造价格/性能数字。

## 结论

当前实现达到了 PoC 可继续验证的水平。主要风险集中在前端 DND 生命周期、CSS 作用域、gate 语义严谨性和 registry 启动路径稳定性。建议先修 P1/P2 问题，再继续扩展模板集合和端云协同策略。
