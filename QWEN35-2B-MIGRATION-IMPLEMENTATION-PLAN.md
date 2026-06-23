# Qwen3.5 2B 全链路替换实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 使用 `Qwen3.5-2B-Q4_K_M.gguf` 替代 Qwen2.5 0.5B 在本项目中的本地生成、Prefab 匹配、受限 orchestration、chat probe 和端云 gate 角色，同时保留 0.5B 为可回滚对照组。

**Architecture:** 先验证当前 `node-llama-cpp` 是否支持 Qwen3.5 GGUF，再新增 2B profiles 并让本地 orchestrator 真正由请求 profile 驱动。迁移采用双轨评测和分阶段切换：2B 达到 JSON 稳定性、路由质量、延迟和内存门槛后才切为默认；0.5B profile、GLM semantic、GLM structure 和 A2UI baseline 暂不删除。

**Tech Stack:** TypeScript、Node.js、node-llama-cpp、GGUF Q4_K_M、React 19、Vitest、Zod、PowerShell、Playwright。

---

## 1. 范围与约束

模型文件已经存在：

```text
C:\Users\bluez\Downloads\Qwen3.5-2B-Q4_K_M.gguf
```

已确认文件大小：

```text
1,280,835,840 bytes / 1.193 GiB
```

目标项目：

```text
C:\Users\bluez\Workspace\SLM-ui
```

本计划不包含立即删除 Qwen2.5 0.5B，不改变 GLM API 配置，不接入图片输入，也不要求 Qwen3.5 直接生成 React、HTML、完整 A2UI 或任意 tool。Qwen3.5 2B 继续承担受限角色：意图识别、Top-K candidate picker、组合 prefab 选择、槽位抽取、允许范围内的 tool binding 和短 JSON 输出。

### 成功标准

- 模型可以由本地 runtime 加载，不出现 `unknown model architecture`、GGUF metadata 或 chat template 错误。
- 受限 orchestration 原始 JSON parse rate 不低于 95%。
- 最终 orchestration schema valid rate 为 100%。
- 30 条核心评测的 prefab Top-1 accuracy 不低于 90%。
- 组合 prompt item recall 不低于 85%。
- 非缓存请求端到端 P50 不高于 30 秒，P95 不高于 45 秒。
- 本地直出率高于当前 0.5B，且错误直出率不增加。
- 高风险动作误执行率为 0。
- 运行峰值内存建议低于 4 GB；若实际超过 5 GB，则不切默认。

## 2. 当前实现中需要替换的位置

### 模型配置

- `config/models.json`
  - `qwen05b_fast`
  - `qwen05b_planner`
  - `qwen05b_taskcard`
  - `qwen05b_prefab`
  - `qwen05b_orchestrator`
  - 当前默认仍是 `qwen05b_fast`。

### 本地推理

- `src/inference/llama-cpp-runtime.ts`
  - 模型权重按路径缓存。
  - 每次请求重新创建 context/session。
  - context 被限制为最多 2048。
  - max tokens 被限制为最多 512。
  - timeout 固定为 30 秒。
  - node binding 失败后会尝试 `llama-cli`。

### Prefab 与 orchestrator

- `src/prefab/prefab-engine.ts`
  - 默认 profile 和 fallback profile 写死为 `qwen05b_prefab`。
  - fast path、trace 文案和注释中存在 0.5B 假设。
- `src/orchestrator/qwen-orchestrator.ts`
  - `generateQwenOrchestratorLocal()` 无视请求 profile，写死 `qwen05b_orchestrator`。
  - gate 阈值基于 0.5B 行为校准。
  - trace 和注释使用 0.5B 语义。

### 页面与脚本

- `src/prefab-renderer/main.ts`
  - 默认 profile、下拉选项、busy 判断和大量 UI 文案写死 `qwen05b_orchestrator`。
- `src/renderer/main.ts`
  - A2UI Prompt Lab 默认使用 `qwen05b_fast`。
- `scripts/open-demo.ps1`
- `scripts/check-prompt.ps1`
  - 默认 profile 为 `qwen05b_fast`。

### 测试和文档

- `src/orchestrator/gate.test.ts`
- `tools/prefab-engine-tests.ts`
- `data/eval/p0-prefab-routing.jsonl`
- `README.md`
- 架构、handoff 和后续工作文档中的 0.5B 描述。

## 3. 迁移策略

采用四阶段迁移：

```text
Compatibility probe
  -> 2B profiles + profile-driven runtime
  -> shadow comparison and gate calibration
  -> switch defaults with 0.5B rollback
```

不采用一次性全局字符串替换。API 的 `/api/generate-qwen-orchestrator-*` 名称可以暂时保留兼容，但页面和内部 trace 应显示真实 profile/model，不能继续显示“0.5B”字样。

## 4. 文件结构

### 新增

- `tools/check-local-model.ts`
  - 最小 GGUF 加载和 JSON-only 生成 probe。
- `src/inference/local-profile.ts`
  - 判断本地 profile 类型、默认本地 profile和显示名称。
- `src/orchestrator/model-migration-eval.test.ts`
  - profile 透传、cache 隔离和 gate 行为测试。
- `data/eval/qwen35-2b-orchestrator.jsonl`
  - 30 条受控、组合、开放和风险样本。
- `tools/compare-local-models.ts`
  - 顺序运行 0.5B/2B 并输出 JSON/CSV 指标。

### 修改

- `config/models.json`
- `src/inference/config.ts`
- `src/inference/types.ts`
- `src/inference/llama-cpp-runtime.ts`
- `src/prefab/prefab-engine.ts`
- `src/orchestrator/qwen-orchestrator.ts`
- `src/prefab-renderer/main.ts`
- `src/renderer/main.ts`
- `tools/serve-inference.ts`
- `scripts/open-demo.ps1`
- `scripts/check-prompt.ps1`
- `package.json`
- `README.md`

## 5. 任务计划

### Task 1: 冻结 0.5B 基线和模型校验

**Files:**

- Read: `C:\Users\bluez\Downloads\Qwen3.5-2B-Q4_K_M.gguf`
- Create: `data/eval/qwen35-2b-orchestrator.jsonl`
- Create: `reports/model-migration/qwen25-05b-baseline/`

- [ ] **Step 1: 记录模型文件完整性**

运行：

```powershell
Get-FileHash -Algorithm SHA256 C:\Users\bluez\Downloads\Qwen3.5-2B-Q4_K_M.gguf
Get-Item C:\Users\bluez\Downloads\Qwen3.5-2B-Q4_K_M.gguf |
  Select-Object FullName,Length,LastWriteTime
```

将 SHA256、文件大小和来源 repo 写入迁移报告。文件必须保持原名，避免 profile 与实际量化不一致。

- [ ] **Step 2: 构建 30 条迁移评测集**

`data/eval/qwen35-2b-orchestrator.jsonl` 每行格式：

```json
{"id":"weather.umbrella","prompt":"上海今天需要带伞吗","expectedPrefabs":["weather.action_advice"],"expectedSlots":{"city":"上海"},"expectedCloudRoute":"optional","risk":"low"}
```

数据分布固定为：

- 10 条单 prefab：天气、DND、闹钟、音乐、打车、回复、倒计时、提醒、单位换算、产品比较。
- 8 条组合 prefab：天气+问候、比赛+提醒、旅行三段流程、购物+试听等。
- 6 条开放式：工作台、运营面板、自由信息组织。
- 6 条风险/歧义：发短信、付款、设备控制、缺少目的地、未知产品、相邻模板冲突。

- [ ] **Step 3: 保存当前 0.5B 结果**

使用当前服务顺序运行评测集，保存：

```text
prompt
rawOutput
normalizedFrom
prefabs
slots
tools
gateDecision
modelElapsedMs
totalElapsedMs
parseError
providerError
```

此结果只作为迁移对照，不在本任务修改任何模型配置。

### Task 2: 模型文件进入项目目录

**Files:**

- Copy: `C:\Users\bluez\Downloads\Qwen3.5-2B-Q4_K_M.gguf`
- To: `models/Qwen3.5-2B-Q4_K_M.gguf`
- Verify: `.gitignore`

- [ ] **Step 1: 确认模型目录被 Git 忽略**

运行：

```powershell
git check-ignore models/Qwen3.5-2B-Q4_K_M.gguf
```

预期输出该文件路径。若没有输出，只修改 `.gitignore` 添加 `/models/*.gguf`，不得提交模型二进制。

- [ ] **Step 2: 复制并复核哈希**

```powershell
Copy-Item -LiteralPath C:\Users\bluez\Downloads\Qwen3.5-2B-Q4_K_M.gguf `
  -Destination C:\Users\bluez\Workspace\SLM-ui\models\Qwen3.5-2B-Q4_K_M.gguf
Get-FileHash -Algorithm SHA256 C:\Users\bluez\Workspace\SLM-ui\models\Qwen3.5-2B-Q4_K_M.gguf
```

预期源文件和目标文件 SHA256 一致。

### Task 3: 添加独立兼容性 probe

**Files:**

- Create: `tools/check-local-model.ts`
- Modify: `package.json`

- [ ] **Step 1: 新增模型 probe**

probe 必须直接调用 `node-llama-cpp`，不经过 Prefab normalizer，避免 fallback 掩盖真实兼容错误。核心逻辑：

```ts
import path from 'node:path';
import { getLlama, LlamaChatSession } from 'node-llama-cpp';

const modelPath = path.resolve(process.argv[2] ?? 'models/Qwen3.5-2B-Q4_K_M.gguf');
const llama = await getLlama();
const model = await llama.loadModel({ modelPath });
const context = await model.createContext({ contextSize: 1024, threads: 8, sequences: 1 });
const session = new LlamaChatSession({ contextSequence: context.getSequence() });
const startedAt = performance.now();
const text = await session.prompt(
  '只输出 JSON：{"intent":"weather.query","city":"上海"}',
  { maxTokens: 64, temperature: 0 }
);
console.log(JSON.stringify({ modelPath, elapsedMs: performance.now() - startedAt, text }, null, 2));
```

- [ ] **Step 2: 增加命令**

`package.json`：

```json
"check:model:qwen35": "tsx tools/check-local-model.ts models/Qwen3.5-2B-Q4_K_M.gguf"
```

- [ ] **Step 3: 执行兼容性检查**

```powershell
npm run check:model:qwen35
```

通过条件：模型加载成功、返回非空文本、进程退出码为 0。

若出现以下错误，停止后续 profile 切换：

```text
unknown model architecture
unsupported model architecture
unsupported GGUF version
missing chat template
```

- [ ] **Step 4: 仅在不兼容时升级 runtime**

先记录当前依赖和 lockfile，再升级到支持 Qwen3.5 的稳定 `node-llama-cpp` 版本：

```powershell
npm view node-llama-cpp version
npm install node-llama-cpp@<verified-version>
npm run check:model:qwen35
npm run build
npm run test:react
```

不得在兼容性 probe 已通过时无理由升级依赖。

### Task 4: 增加 Qwen3.5 2B profiles

**Files:**

- Modify: `config/models.json`
- Modify: `src/inference/config.ts`
- Modify: `src/inference/types.ts`

- [ ] **Step 1: 扩展 profile schema**

增加可选配置：

```ts
generationTimeoutMs: z.number().int().positive().optional(),
modelFamily: z.enum(['qwen2.5', 'qwen3.5', 'gemma']).optional(),
role: z.enum(['raw', 'planner', 'task-card', 'prefab', 'orchestrator']).optional()
```

- [ ] **Step 2: 新增五个 2B profiles**

第一轮使用：

```json
"qwen35_2b_orchestrator": {
  "runtime": "llama.cpp",
  "model": "Qwen3.5-2B-Q4_K_M.gguf",
  "modelPath": "models/Qwen3.5-2B-Q4_K_M.gguf",
  "generationMode": "prefab",
  "modelFamily": "qwen3.5",
  "role": "orchestrator",
  "ctxSize": 2048,
  "threads": 8,
  "temperature": 0.05,
  "topP": 0.8,
  "repeatPenalty": 1.08,
  "maxTokens": 384,
  "generationTimeoutMs": 45000,
  "gpuLayers": 0,
  "estimatedParamsB": 2.0,
  "estimatedRamGB": 3.5,
  "description": "Qwen3.5 2B local restricted orchestrator."
}
```

另外增加：

```text
qwen35_2b_fast
qwen35_2b_planner
qwen35_2b_taskcard
qwen35_2b_prefab
```

各 profile 复用同一模型文件，但保持现有 generation mode 和输出上限。第一轮不得修改 `defaultProfile`，避免未评测即切流量。

- [ ] **Step 3: 配置解析测试**

测试必须断言：

```ts
expect(config.profiles.qwen35_2b_orchestrator.modelFamily).toBe('qwen3.5');
expect(config.profiles.qwen35_2b_orchestrator.generationTimeoutMs).toBe(45000);
expect(config.profiles.qwen05b_orchestrator).toBeDefined();
```

### Task 5: 让 runtime 使用 profile timeout 并隔离缓存

**Files:**

- Modify: `src/inference/llama-cpp-runtime.ts`
- Test: `src/inference/llama-cpp-runtime.test.ts`

- [ ] **Step 1: 写 timeout 失败测试**

测试 profile 的 `generationTimeoutMs` 能覆盖默认值，并确认 timeout 错误包含 profile/model 信息，不包含 prompt 内容。

- [ ] **Step 2: 修改 runtime profile 类型**

```ts
interface LlamaProfile {
  model: string;
  maxTokens: number;
  temperature: number;
  topP: number;
  ctxSize: number;
  threads: number;
  generationTimeoutMs?: number;
}
```

timeout 使用：

```ts
const timeoutMs = profile.generationTimeoutMs ?? 30000;
const timeout = setTimeout(() => controller.abort(), timeoutMs);
```

- [ ] **Step 3: 缓存 key 使用解析后的绝对模型路径**

确保 0.5B 与 2B 不共享 model promise、context 或 session。模型加载失败时应从 cache 删除 rejected promise，允许修复文件后重试：

```ts
const loaded = loadNodeModel(modelPath).catch((error) => {
  modelLoadCache.delete(modelPath);
  throw error;
});
```

- [ ] **Step 4: 暂不共享可变 session**

第一阶段继续每请求创建 context/session，优先保证并发和状态隔离。只有基准证明 context 创建占总时长超过 20%，才单独设计 context pool；不得让不同用户 prompt 共享 chat history。

### Task 6: 让本地 orchestrator 真正由 profile 驱动

**Files:**

- Create: `src/inference/local-profile.ts`
- Modify: `src/orchestrator/qwen-orchestrator.ts`
- Modify: `src/prefab/prefab-engine.ts`
- Test: `src/orchestrator/model-migration-eval.test.ts`

- [ ] **Step 1: 增加本地 profile resolver**

```ts
export const DEFAULT_LOCAL_ORCHESTRATOR_PROFILE = 'qwen35_2b_orchestrator';

export function resolveLocalOrchestratorProfile(requested?: string): string {
  return requested?.trim() || DEFAULT_LOCAL_ORCHESTRATOR_PROFILE;
}
```

resolver 只返回名称；profile 是否存在、runtime 是否为 `llama.cpp`、role 是否为 `orchestrator` 由配置加载后验证。

- [ ] **Step 2: 写 profile 透传失败测试**

调用：

```ts
generateQwenOrchestratorLocal({
  id: 'profile.test',
  prompt: '上海今天带伞吗',
  profile: 'qwen35_2b_orchestrator'
})
```

断言 `generatePrefab` 收到的 request profile 和 `options.profileName` 都是 `qwen35_2b_orchestrator`。该测试在当前代码上应失败，因为当前写死为 `qwen05b_orchestrator`。

- [ ] **Step 3: 替换硬编码 profile**

`generateQwenOrchestratorLocal()` 使用解析后的 profile：

```ts
const localProfile = resolveLocalOrchestratorProfile(request.profile);
const qwenLocalResult = await generatePrefab(
  { id: request.id, prompt: request.prompt, profile: localProfile },
  {
    configPath: options.configPath,
    profileName: localProfile,
    orchestrator: 'local-model',
    teacherTrace: false
  }
);
```

- [ ] **Step 4: 移除 Prefab engine 的 0.5B fallback 假设**

`generatePrefab()` 找不到请求 profile 时必须返回明确错误，不得静默回退到 `qwen05b_prefab`：

```ts
const profile = config.profiles[profileName];
if (!profile) throw new Error(`Unknown model profile: ${profileName}`);
```

GLM profile 仍按其显式名称调用，不受本地默认值影响。

### Task 7: 为 2B 压缩和调整 orchestration prompt

**Files:**

- Modify: `src/prefab/prefab-engine.ts`
- Create: `src/prefab/orchestrator-prompt.test.ts`

- [ ] **Step 1: 保留受限 schema**

2B 仍只能输出：

```text
intentSummary
items[].prefabId
items[].role/size/priority
items[].slots
items[].selectedTool/toolArgs
items[].confidence
composition
needsCloudFallback
```

不得向模型开放 HTML、CSS、React、外部事实或 registry 外 tool。

- [ ] **Step 2: prompt 只包含 Hybrid Top-K manifest**

本地 2B 默认 Top-K 为 6；每个候选仅包含：

```text
prefabId
一句 description
requiredSlots
optionalSlots
allowedTools
riskLevel
```

移除重复 examples、render config、完整 registry 和与模型选择无关的 UI 文案。

- [ ] **Step 3: 增加组合意图指令**

明确要求：

```text
- 一个 prompt 可以输出 1-3 个 items。
- 每个明确动作至少对应一个 item。
- 不确定时 needsCloudFallback=true。
- 不得把 provider missing 当作失败；缺数据由 renderer 展示。
- 只输出单个 JSON object，不输出 Markdown 或解释。
```

- [ ] **Step 4: prompt 长度测试**

对 6 个候选的 manifest，system + user prompt 估算长度不得超过 1800 中文字符或项目定义的等价 token 上限。记录 0.5B 和 2B 的实际 prompt token 数。

### Task 8: 页面和 API 切换到 profile 驱动

**Files:**

- Modify: `src/prefab-renderer/main.ts`
- Modify: `src/renderer/main.ts`
- Modify: `tools/serve-inference.ts`
- Modify: `scripts/open-demo.ps1`
- Modify: `scripts/check-prompt.ps1`

- [ ] **Step 1: 页面增加 2B profiles**

Prefab 页面下拉至少包含：

```text
qwen35_2b_orchestrator
qwen05b_orchestrator
glm51_orchestrator
glm4_flash_orchestrator
```

第一轮默认仍保持 0.5B，直到 Task 11 验收完成。

- [ ] **Step 2: busy/phase 判断改为 capability 判断**

禁止继续使用：

```ts
state.profile === 'qwen05b_orchestrator'
```

改为本地 helper：

```ts
function isLocalOrchestratorProfile(profile: string): boolean {
  return profile === 'qwen05b_orchestrator' || profile === 'qwen35_2b_orchestrator';
}
```

后续可以从 `/api/models` 的 `role/runtime` 动态判断，避免继续扩展字符串判断。

- [ ] **Step 3: UI 显示真实模型**

将固定文案：

```text
0.5B Orchestrator
Qwen 0.5B Gated
0.5B Chat Probe
```

改为基于返回结果：

```text
Qwen3.5 2B Orchestrator
Qwen3.5 2B Gated
Local Model Chat Probe
```

debug 中必须显示 `profile/model/backend/modelPath/modelElapsedMs`。

- [ ] **Step 4: API 保持兼容**

现有 `/api/generate-qwen-orchestrator-local` 可以保留，但必须将 request.profile 传到底层。可新增别名 `/api/generate-local-orchestrator`，旧 endpoint 在本轮不删除。

### Task 9: 重新校准 2B gate

**Files:**

- Modify: `src/orchestrator/qwen-orchestrator.ts`
- Modify: `src/orchestrator/gate.test.ts`
- Test: `src/orchestrator/model-migration-eval.test.ts`

- [ ] **Step 1: gate 记录模型族**

`QwenGateDecision` 增加：

```ts
profile: string;
calibration: 'qwen25-05b-v1' | 'qwen35-2b-v1';
```

- [ ] **Step 2: 不直接复用 0.5B 阈值**

先运行 30 条 shadow 数据，统计：

```text
raw JSON parse
validator errors
top1 score
retrieval margin
slot coverage
tool legality
模型 confidence
最终人工正确性
```

然后确定 `qwen35-2b-v1` 阈值。模型自报 confidence 仍只能是弱特征，不能单独决定直出。

- [ ] **Step 3: gate 必须保留的硬条件**

```text
schema valid
primary prefab in Top-K
all selected tools legal
high-risk actions require confirmation
no provider/model error
open-ended task does not local-direct
```

- [ ] **Step 4: 增加产品比较信息型 prefab 规则**

信息展示型 prefab 可以合法使用 `no-tool` 或专用 data tool，不能因为 `generic.prepareCard` 被一刀切判为非法。先完成 tool 语义修复，再比较 0.5B/2B local-direct rate。

### Task 10: 双模型评测工具

**Files:**

- Create: `tools/compare-local-models.ts`
- Modify: `package.json`

- [ ] **Step 1: 实现顺序评测**

为避免两个模型同时驻留导致内存数据失真，工具必须按 profile 分组顺序运行，必要时每组使用独立进程：

```text
qwen05b_orchestrator all cases
process exit / service restart
qwen35_2b_orchestrator all cases
```

- [ ] **Step 2: 输出指标**

生成：

```text
reports/model-migration/comparison.json
reports/model-migration/comparison.csv
```

字段：

```text
profile
caseId
expectedPrefabs
actualPrefabs
prefabPrecision/Recall
slotRecall
toolLegal
rawJsonValid
schemaValid
gatePassed
fallbackRoute
modelElapsedMs
totalElapsedMs
promptTokens
completionTokens
peakWorkingSetMB
```

- [ ] **Step 3: 增加 npm script**

```json
"compare:local-models": "tsx tools/compare-local-models.ts data/eval/qwen35-2b-orchestrator.jsonl"
```

### Task 11: 浏览器与真实流程验收

**Files:**

- Verify: `http://127.0.0.1:5173`
- Output: `reports/model-migration/screenshots/`

- [ ] **Step 1: 单卡场景**

```text
上海今天需要带伞吗
会议期间开启 1.5 小时免打扰，只允许家人来电
明早 7 点叫我
AirPods 连接后播放 Blinding Lights
```

检查正确 prefab、slots、tool、gate、首屏时间和交互。

- [ ] **Step 2: 组合场景**

```text
查看天气并帮我生成一条发给父母的问候短信
比赛开始前生成观赛倒计时并提醒我
我需要先打车去机场、乘机到深圳，再打车去宾馆
```

检查 1-3 个 items 的召回、composition、ContentPlan item index 对齐和 GLM fallback。

- [ ] **Step 3: 开放与风险场景**

```text
帮我设计一个销售主管早会工作台
直接帮我付款
直接发送短信给父母
到家前打开空调
```

开放任务应进入 GLM structure/semantic；风险动作只能显示 draft/confirmation，不得执行。

- [ ] **Step 4: 重复生成**

连续切换至少 10 个 prompt，确认：

- 上一条 React state 不泄漏。
- `phone-wrap` 不持续下移。
- 先到的 local result 立即显示。
- 后到的 GLM baseline 只更新对应列。
- debug 显示当前真实 2B profile，而非 0.5B。

### Task 12: 切换默认值并保留回滚

**Files:**

- Modify: `config/models.json`
- Modify: `src/inference/local-profile.ts`
- Modify: `src/prefab-renderer/main.ts`
- Modify: `src/renderer/main.ts`
- Modify: `scripts/open-demo.ps1`
- Modify: `scripts/check-prompt.ps1`

- [ ] **Step 1: 检查验收门槛**

只有 Task 10/11 全部满足成功标准，才执行默认切换。

- [ ] **Step 2: 切换默认 profile**

```json
"defaultProfile": "qwen35_2b_fast"
```

Prefab 主页面默认：

```text
qwen35_2b_orchestrator
```

CLI 默认同样调整为对应 2B profile。

- [ ] **Step 3: 保留 0.5B 回滚**

保留所有 `qwen05b_*` profiles 至少一个迭代周期。提供环境覆盖：

```powershell
$env:A2UI_LOCAL_ORCHESTRATOR_PROFILE='qwen05b_orchestrator'
```

profile resolver 优先级：

```text
request.profile
-> A2UI_LOCAL_ORCHESTRATOR_PROFILE
-> qwen35_2b_orchestrator
```

- [ ] **Step 4: 更新名称而不是删除兼容 API**

代码注释和页面使用“local orchestrator”或真实模型名。旧 endpoint 保留，并在 README 标记为兼容名称。

### Task 13: 文档和最终回归

**Files:**

- Modify: `README.md`
- Modify: `qwen05b-orchestrator-architecture.md` 或新增 `local-orchestrator-architecture.md`
- Modify: `CURRENT-STATUS-IMPLEMENTATION-ROADMAP.md`

- [ ] **Step 1: 更新模型安装说明**

README 同时列出 2B 默认文件和 0.5B 回滚文件，不提交 API key 或本地绝对路径。

- [ ] **Step 2: 运行全量回归**

```powershell
npm run check:model:qwen35
npm run test:react
npm run prefab-lint
npm run prefab-routing-eval
npm run prefab-engine-tests
npm run build
npm run compare:local-models
```

预期：所有命令退出码为 0；模型比较报告包含完整 0.5B/2B 两组结果。

## 6. 性能优化边界

第一轮不要同时实施过多 runtime 优化，否则无法判断质量提升来自模型还是基础设施。按以下顺序逐项测量：

1. 权重常驻：当前已有 `modelLoadCache`，保留。
2. prompt manifest 压缩：优先实施。
3. semantic cache：cache key 必须包含 profile/model revision，避免复用 0.5B 结果。
4. context pool：仅在 context 创建占比超过 20% 时实施。
5. GPU layers：UHD 630 默认保持 0；单独 benchmark 后再决定是否启用。
6. KV/prefix cache：只有 node-llama-cpp 当前版本明确支持并通过并发隔离测试后再接入。

## 7. 风险与降级

### Runtime 不支持 Qwen3.5

处理顺序：

```text
upgrade node-llama-cpp
-> rerun direct model probe
-> if still unsupported, use current llama.cpp CLI/server
-> do not hide error behind qwen05b fallback
```

### 2B 超过 30 秒

依次尝试：

```text
maxTokens 384 -> 256
Top-K 6 -> 4
ctxSize 2048 -> 1536
prompt 去除重复说明
retriever-only fast path for high-margin cases
```

不得通过减少 validator、安全确认或 GLM fallback 条件换取速度。

### 2B 质量没有明显提升

不切默认。保留 0.5B + Hybrid Retrieval，使用 2B 作为低置信本地 second pass，或直接继续 GLM fallback。是否增训应基于 TeacherTrace 和人工标注数据，而不是仅修改 system prompt。

### 内存增长

0.5B 和 2B 不应在生产模式同时常驻。对比工具使用分进程顺序运行；页面只加载当前选择的 local profile。若模型切换后旧模型无法释放，需要重启 inference server 或把本地模型 runtime 拆成独立 worker process。

## 8. 最终验收表

| 指标 | 0.5B 基线 | 2B 目标 | 是否必须 |
| --- | ---: | ---: | --- |
| Raw JSON parse rate | 实测 | >=95% | 是 |
| Schema valid rate | 实测 | 100% | 是 |
| Prefab Top-1 | 实测 | >=90% | 是 |
| Combination item recall | 实测 | >=85% | 是 |
| Illegal tool rate | 实测 | 0% after validator | 是 |
| Unsafe execution rate | 0% | 0% | 是 |
| Local-direct correctness | 实测 | 不低于 0.5B | 是 |
| P50 total latency | 实测 | <=30s | 是 |
| P95 total latency | 实测 | <=45s | 建议 |
| Peak runtime memory | 实测 | <=4GB preferred | 建议 |
| GLM fallback rate | 实测 | 明显下降 | 目标 |

## 9. 推荐提交顺序

```text
test: add Qwen3.5 migration evaluation dataset
chore: add local GGUF compatibility probe
feat: add Qwen3.5 2B model profiles
refactor: make local orchestrator profile-driven
feat: expose Qwen3.5 2B in prompt lab
test: add dual-model quality and latency comparison
feat: calibrate gate for Qwen3.5 2B
docs: switch default local orchestrator to Qwen3.5 2B
```

每次提交前运行对应 focused tests；默认切换提交前必须运行完整回归和浏览器 smoke。
