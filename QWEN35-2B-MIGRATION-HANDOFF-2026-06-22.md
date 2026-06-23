# Qwen3.5 2B 迁移进度与交接

更新时间：2026-06-22

目标项目：`C:\Users\bluez\Workspace\SLM-ui`

目标模型：`models/Qwen3.5-2B-Q4_K_M.gguf`

## 1. 当前结论

Qwen3.5 2B 已接入本地 runtime、模型 profile、local orchestrator 和页面入口。当前关键代码可以完成 TypeScript/Vite 构建，模型文件也能被 `node-llama-cpp` 加载并生成非空文本。

迁移尚未完成最终验收。加入 `/no_think` 和 192-token orchestration 上限后，还需要重新运行真实 orchestrator smoke，确认短 JSON 能在目标时间内完成，并据此校准 gate。

## 2. 已完成实现

### 2.1 模型与配置

- 模型文件已存在：`models/Qwen3.5-2B-Q4_K_M.gguf`，大小 `1,280,835,840` bytes。
- `config/models.json` 已包含五个 Qwen3.5 profiles：
  - `qwen35_2b_fast`
  - `qwen35_2b_planner`
  - `qwen35_2b_taskcard`
  - `qwen35_2b_prefab`
  - `qwen35_2b_orchestrator`
- `qwen35_2b_orchestrator.maxTokens` 已压缩为 `192`。
- `generationTimeoutMs`、`modelFamily`、`role` 已进入配置 schema 和类型定义。
- Qwen2.5 0.5B profiles 保留作为回滚和对照组。

### 2.2 本地 runtime

- `node-llama-cpp` 使用模型原生 chat wrapper。
- system prompt 与 user prompt 分开传入 `LlamaChatSession`，不再把伪对话转录当成单个 user message。
- `modelFamily=qwen3.5` 时，user turn 自动追加 `/no_think`，用于关闭本任务不需要的长推理。
- timeout 使用 profile 的 `generationTimeoutMs`。
- timeout 错误包含模型路径，不包含用户 prompt。
- model cache 使用绝对模型路径隔离，加载失败会清理 rejected promise。

### 2.3 Orchestrator 与云端隔离

- 新增 `src/inference/local-profile.ts`。
- 默认本地 orchestrator profile 为 `qwen35_2b_orchestrator`。
- `generateQwenOrchestratorLocal()` 会透传请求 profile，不再写死 `qwen05b_orchestrator`。
- local 阶段调用 `generatePrefab(... allowCloudFallback: false)`。
- 因此本地模型失败时不会在 Prefab engine 内偷偷调用 GLM；GLM fallback 只由分阶段 API 显式启动。
- 未知 profile 直接抛出 `Unknown model profile`，不再静默回退 0.5B。

### 2.4 Prompt 压缩

- 本地 orchestrator 仍只允许输出受限 `OrchestrationPlan` JSON。
- manifest 只保留：
  - `prefabId`
  - 简短 description
  - required/optional slots
  - allowed tools
  - risk
- 六候选 prompt 已通过 `<= 1800` 字符测试。
- 保留 1-3 items、多意图、禁止编造外部事实和低置信云端 fallback 指令。

### 2.5 页面入口

- Prefab 页面默认 profile 已改为 `qwen35_2b_orchestrator`。
- 页面下拉同时保留 2B、0.5B、GLM profiles。
- progressive local flow 同时识别 `qwen35_2b_orchestrator` 和 `qwen05b_orchestrator`。
- busy 状态显示真实本地模型名称。
- A2UI Prompt Lab 默认改为 `qwen35_2b_fast`。

## 3. 已完成验证

### 3.1 构建

在实际项目目录执行：

```powershell
cd $HOME\Workspace\SLM-ui
npm run build
```

2026-06-22 最新结果：成功，TypeScript 编译和 Vite production build 均退出码 0；共转换 1605 个模块。

### 3.2 测试

迁移前完整基线：15 个 test files、83 tests 全部通过。

本轮新增并单独验证通过：

- `src/inference/local-profile.test.ts`：2 tests
- `src/prefab/prefab-engine.profile.test.ts`：1 test
- `src/orchestrator/model-migration-eval.test.ts`：1 test
- `src/prefab/orchestrator-prompt.test.ts`：1 test
- `src/inference/llama-cpp-runtime.test.ts`：包含 native chat 输入测试后共 5 tests

注意：最后一次“实际目录完整 Vitest 复跑”被 Codex 工具额度限制阻止，因此不能声称最终完整测试集已在同步后重新运行。构建已在同步后重新运行并通过。

### 3.3 模型兼容性

执行真实 GGUF probe：

```powershell
npm run check:model:qwen35
```

模型成功加载并返回非空文本。一次简单问答的 generation time 约 `7.96s`，输出明确自报 Qwen3.5。

### 3.4 第一次 orchestrator smoke

在加入 `/no_think` 和 192-token 上限之前，DND prompt 的结果为：

```text
profile=qwen35_2b_orchestrator
model=Qwen3.5-2B-Q4_K_M.gguf
modelElapsedMs=51741
normalizedFrom=parse_repair
rawOutput=""
finalPrefab=focus.dnd_session
gatePassed=false
cloudAttempted=false
```

这证明：

- profile 透传和 local-only 隔离生效。
- deterministic renderer 能在模型失败时产生正确 DND prefab。
- 当时的 45 秒窗口不足以完成长 orchestration 输出。
- 该结果不能用于评价 `/no_think + 192 tokens` 后的性能，因为修改后尚未重跑真实 smoke。

## 4. 当前阻塞

GLM API 当前限流，不应作为本地迁移测试的前置条件。

Codex 当前工具额度限制阻止了：

- 修改后再次调用真实 2B orchestrator endpoint。
- 最终完整 Vitest 复跑。
- 自动重启 `8787` inference server。

代码本身没有已知构建阻塞。

## 5. 下一位 Agent 的执行顺序

### P0：重启服务并验证修改后的 2B local smoke

```powershell
cd $HOME\Workspace\SLM-ui

$listener = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue
if ($listener) { Stop-Process -Id $listener.OwningProcess -Force }

npm run serve:inference
```

另开终端：

```powershell
$body = @{
  id = 'qwen35.weather.smoke'
  prompt = '上海今天需要带伞吗'
  profile = 'qwen35_2b_orchestrator'
} | ConvertTo-Json

Invoke-RestMethod `
  -Method Post `
  -Uri 'http://127.0.0.1:8787/api/generate-qwen-orchestrator-local' `
  -ContentType 'application/json' `
  -Body $body `
  -TimeoutSec 90
```

必须记录：

```text
debug.profile
debug.model
debug.backend
debug.rawOutput
debug.normalizedFrom
debug.modelElapsedMs
debug.elapsedMs
plan.prefabId
orchestrationPlan.items
gateDecision
cloudFallbackTrace.attempted
```

通过条件：

- `profile=qwen35_2b_orchestrator`
- `backend=node-llama-cpp`
- raw output 非空且可提取 JSON
- `normalizedFrom=model`
- `cloudFallbackTrace.attempted=false`
- 天气 prompt 命中 `weather.action_advice`
- 目标 P50 先以 `<30s` 验证；若仍超过 45s，不要继续盲目增大 timeout

### P0：运行完整测试

```powershell
cd $HOME\Workspace\SLM-ui
npm run test:react
npm run build
```

若测试失败，先区分环境启动错误与断言失败。Vitest/esbuild 在受限沙箱中可能因父目录读取权限失败；在普通 PowerShell 终端运行不应有该限制。

### P1：确认 `/no_think` 是否真正生效

对同一 prompt 比较：

- 当前 `qwen35_2b_orchestrator`
- 临时移除 `/no_think` 的实验分支

记录首 token、completion tokens、total elapsed、raw JSON。若 `/no_think` 仍不能将请求压到目标范围，应继续减少 schema 字段或改为两阶段短计划，不要把 timeout 无限放大。

### P1：30 条迁移评测与 gate 校准

完成 `data/eval/qwen35-2b-orchestrator.jsonl`，覆盖：

- 10 条单 prefab
- 8 条组合 prefab
- 6 条开放场景
- 6 条风险或歧义场景

分别运行 `qwen05b_orchestrator` 和 `qwen35_2b_orchestrator`，记录 JSON parse、prefab、slot、tool、gate、耗时、内存。不要直接复用 0.5B gate 阈值。

### P2：浏览器验收

打开 `http://127.0.0.1:5173`，确认：

- 默认选中 `qwen35_2b_orchestrator`
- local result 会先显示
- debug 显示真实 profile/model/backend/model path/time
- 低置信时才进入显式 GLM fallback
- 0.5B profile 可正常回滚

## 6. 不应重复或回退的工作

- 不要重新复制或下载模型，文件已经存在。
- 不要恢复伪 `### System/### User` transcript 给 `LlamaChatSession`。
- 不要让 local Prefab engine 隐式调用 GLM。
- 不要删除 0.5B profiles，它们是迁移对照和回滚路径。
- 不要用 deterministic fallback 的正确 prefab 结果冒充模型原始生成成功。
- GLM 限流期间，优先完成 local-only 数据收集和 gate 校准。

## 7. 关键文件

- `config/models.json`
- `src/inference/local-profile.ts`
- `src/inference/llama-cpp-runtime.ts`
- `src/prefab/prefab-engine.ts`
- `src/orchestrator/qwen-orchestrator.ts`
- `src/prefab-renderer/main.ts`
- `src/renderer/main.ts`
- `tools/check-local-model.ts`
- `QWEN35-2B-MIGRATION-IMPLEMENTATION-PLAN.md`

