# Qwen3.5 2B 迁移进度与交接（Agent #2 更新）

更新时间：2026-06-22（接续 `QWEN35-2B-MIGRATION-HANDOFF-2026-06-22.md`）

## 1. 本轮关键发现与修复

### 1.1 根因（P0）：node-llama-cpp 未自动选择 Qwen3.5 chat wrapper

- **现象**：2B 模型在简单 prompt 上输出为空、耗时 11–54s 不确定；`wrapperName` 解析为 `"unknown"`。
- **根因**：`node-llama-cpp@3.18.1` 不会为 Qwen3.5（thinking model）自动构造 chat wrapper。没有 wrapper 时，模型按 "auto" thoughts 生成 `<think>` 或早出 EOS，结果空/不稳。`/no_think` 文本追加只是弱补偿，wrapper 不在场时不生效。
- **修复**：在 `src/inference/llama-cpp-runtime.ts` 的 `generateWithNodeLlamaCpp` 中，当 `profile.modelFamily === 'qwen3.5'` 时显式传入 `new QwenChatWrapper({ variation: '3.5', thoughts: 'discourage' })` 给 `LlamaChatSession`。
- **验证（独立进程）**：
  - `1+1=?只回答数字。` → `"2"`（修复前为空）
  - `只输出JSON：{"intent":"weather","city":"上海"}` → 完整有效 JSON（修复前为空）
  - 完整 2060 字符 orchestration prompt → 57s 内产出合法 `OrchestrationPlan`，命中 `weather.action_advice`，`slots={city:上海,date:今天}`，`selectedTool=weather.getForecast`。

同时移除了 user prompt 的 `/no_think` 文本追加（wrapper 是权威抑制方式），并同步更新了 `tools/check-local-model.ts` 使用相同 wrapper。

### 1.2 性能基线（独立进程 / 真实 server code path）

通过 `generatePrefab(profileName='qwen35_2b_orchestrator')` 独立进程复测（`tools/_finalcheck.ts` 类脚本）：

```
normalizedFrom: model
backend: node-llama-cpp
modelElapsedMs: 75792   (≈76s)
rawOutput: {"version":"orchestration.0.1","intentSummary":"查询上海今日天气...","items":[{"prefabId":"weather.action_advice",...}]}
plan.prefabId: weather.action_advice
```

**结论：迁移代码本身正确，2B 在 75s 内能产出合法、命中正确的 OrchestrationPlan。**

### 1.3 server 侧最终验证（已通过，前次结论已纠正）

**前次误判**：曾记录"server 长驻进程事件循环与 node-llama-cpp 抢调度导致 2B 超时"，并据此把 timeout 一路调到 90s。**该结论错误**。

**真实根因**：测试命令的编码问题。用 `curl -d '{"prompt":"上海..."}'`（bash heredoc 内联中文）时，Windows bash→curl→HTTP 链路把 UTF-8 中文转成乱码字节，2B 收到乱码 prompt 后判断"用户输入包含乱码字符，意图不明"并输出 `generic.clarify_card`，且因 prompt 异常输出偏长被 timeout 截断。

**正确测法**：用 UTF-8 文件 + `curl --data-binary @file`（字节保留），server 完全正常。

**最终 server 验证结果（curl --data-binary @utf8-file）**：

| 用例 | profile | normalizedFrom | backend | 命中 prefab | slots | modelMs | gate |
|---|---|---|---|---|---|---|---|
| 上海今天需要带伞吗 | qwen35_2b_orchestrator | model | node-llama-cpp | weather.action_advice ✅ | city:上海,date:今天 | 55722 | **PASS** (8/8 checks) |
| 会议期间帮我开启两小时免打扰，只允许家人来电 | qwen35_2b_orchestrator | model | node-llama-cpp | focus.dnd_session ✅ | eventName:会议期间,duration:两小时,allowedContacts:家人 | 61352 | **PASS** (8/8 checks) |
| 上海今天需要带伞吗 | qwen05b_orchestrator（回滚对照） | model | node-llama-cpp | weather.action_advice ✅ | — | 24365 | PASS |

`cloudAttempted=false`（本地隔离生效，无 GLM 泄漏）。**2B 迁移路径在 server 侧完全打通。**

## 2. 配置变更（本轮）

- `config/models.json`：5 个 qwen35_2b profile 的 `generationTimeoutMs` 统一为 `75000`（实测 2B server 端 55–62s，75s 留 ~15s 余量；不需要再上调）。
- 测试断言已同步：`config.test.ts`、`llama-cpp-runtime.test.ts`（`/no_think` 文本断言改为 wrapper-based）。

## 3. 已完成验证（本轮）

| 检查 | 结果 |
|---|---|
| `npm run build` | ✓ Vite production build 通过（gzip JS 96.53 KB / CSS 4.87 KB） |
| `npm run test:react` | ✓ 90/90（19 files） |
| `npm run prefab-engine-tests` | ✓ 227 passed |
| `npm run prefab-routing-eval` | ✓ ALL PASS |
| `npm run prefab-lint` | ✓ 0 error / 0 warning |
| `npm run check:model:qwen35` | ✓ OK（wrapper 改进后更稳定） |

## 4. 下一位 Agent 的执行顺序

### P0-A：~~解决 server 侧推理调度~~（已解决，前次误判已纠正）

server 侧 2B 已完全打通（见 §1.3）。无 worker-thread / prompt-cache 的硬性需求；若未来要降延迟到 <30s，再考虑 prompt prefix cache（node-llama-cpp 的 `LlamaContextSequence` 支持）或 worker_threads，属于性能优化而非正确性。

### P0-B：浏览器验收（5173）

- 确认 5173 前端默认 profile = `qwen35_2b_orchestrator`、下拉含 2B/0.5B/GLM。
- 浏览器发请求走 fetch（UTF-8 body 正确），不会遇到 curl heredoc 的编码坑——所以前端应能直接看到 2B 的合法本地结果。
- 验证：local result 先显示、debug 字段（profile/model/backend/modelPath/time）真实、低置信才进显式 GLM fallback、0.5B profile 可回滚。

### P1：30 条评测与 gate 校准（数据集已建，待跑全量）

- `data/eval/qwen35-2b-orchestrator.jsonl` 已建（30 条：single10/combo8/open6/risk4/ambig2）。
- 评测脚本 `tools/compare-local-models.ts`（`npm run eval:compare-models`），独立 tsx 进程跑 `generatePrefab`，分别对两个 orchestrator 采集 JSON parse / prefab / slot / tool / gate / 耗时。已用 `--limit 1` smoke 验证（0.5B 33s、2B 75s 都 HIT+gate pass）。
- **待办**：跑完整 30 条（约 50 分钟），据 2B 实测分布校准 gate（不要直接套 0.5B 阈值）。

## 5. 不应回退的工作

- **不要移除 `QwenChatWrapper`**——这是 2B 能稳定输出 JSON 的关键，去掉会回到空输出。
- **不要恢复 `/no_think` 文本追加**——wrapper 是权威抑制，文本追加在无 wrapper 时不生效，二者并存反而干扰。
- **不要用 bash heredoc `curl -d '中文'` 测中文 prompt**——Windows 下 UTF-8 会损坏，必须用 `--data-binary @utf8file` 或前端 fetch。这是前次误判的根源。
- 不要把 server timeout 调到 90s 以上——75s 已足够（实测 55–62s）。
- 不要删除 0.5B profiles（回滚对照）。

## 6. 关键文件（本轮改动）

- `src/inference/llama-cpp-runtime.ts` — QwenChatWrapper 注入、移除 `/no_think` 文本
- `tools/check-local-model.ts` — probe 同步使用 wrapper
- `config/models.json` — 5 个 2B profile timeout = 75000
- `src/inference/config.test.ts`、`src/inference/llama-cpp-runtime.test.ts` — 断言同步
