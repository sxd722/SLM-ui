# Template Upgrade Review and Test Plan

## Scope

This review covers the uncommitted template upgrade described in `TEMPLATE-UPGRADE-CHANGES.md`.

Changed files inspected:

- `src/prefab/prefab-engine.ts`
- `src/prefab-renderer/main.ts`
- `src/structure/structure-engine.ts`
- `package.json`
- `data/prefabs/*.json`
- `data/eval/p0-prefab-routing.jsonl`
- `tools/prefab-lint.ts`
- `tools/prefab-routing-eval.ts`

Verification commands run:

```powershell
cd C:\Users\bluez\Workspace\SLM-ui
npx tsc --noEmit
npm run build
npm run prefab-lint
npm run prefab-routing-eval
```

Observed results:

- `npx tsc --noEmit`: passed.
- `npm run prefab-lint`: passed, `0 error(s), 0 warning(s)`.
- `npm run prefab-routing-eval`: completed with `113/115 top-1`, `115/115 top-3`.
- `npm run build`: failed in Vite/Rollup.

## Review Findings

### P0: Frontend build is broken by importing Node-only prefab engine code

File:

- `src/prefab-renderer/main.ts`

Current import:

```ts
import { renderConfigForPrefab, titleForPrefab } from '../prefab/prefab-engine';
```

Problem:

`prefab-engine.ts` imports Node-only modules and server/runtime dependencies:

- `node:path`
- `node:fs`
- `node:fs/promises`
- inference config/runtime
- `node-llama-cpp` dependency graph

Because `main.ts` now performs a value import from `prefab-engine.ts`, Vite pulls the server-side inference/runtime module graph into the browser bundle.

Observed build failure:

```text
[vite]: Rollup failed to resolve import "electron"
from node_modules/node-llama-cpp/dist/bindings/utils/testBindingBinary.js
```

Impact:

- The H5 page cannot be production-built.
- This is a release blocker.
- `tsc --noEmit` does not catch it because the issue occurs during Vite browser bundling.

Recommended fix:

Create a browser-safe shared module for render metadata, for example:

```text
src/prefab/prefab-render-metadata.ts
```

It should contain only browser-safe code and static JSON imports or generated constants:

- `renderConfigForPrefab`
- `titleForPrefab`
- default tool map if needed by frontend fallback

Do not import `prefab-engine.ts` from frontend code.

Alternative:

Have the backend return `title` and `renderConfig` in `PrefabGenerationResult`, so frontend never needs registry lookup.

### P1: Routing eval does not validate the actual end-to-end decision path

File:

- `tools/prefab-routing-eval.ts`

Current eval logic:

```ts
const candidates = retrievePrefabs(item.prompt, 3);
const routedIds = resolveIntentPrefabIds(item.prompt);
const top = routedIds[0] ?? retrievedIds[0] ?? '<none>';
```

Problem:

This measures only:

- explicit intent rules
- retriever top-3

It does not exercise:

- Qwen raw output bias
- `validateOrchestrationPlan`
- `mergeExplicitIntentItems`
- allowed tool repair
- slot extraction
- `executePrefabTool`
- frontend renderer
- fallback gate

Impact:

The reported `98.3% top-1 / 100% top-3` is useful as a router-unit metric, but it does not prove that `qwen05b_orchestrator` will produce correct rendered cards.

Recommended fix:

Add a second eval runner that calls the real local API or `generatePrefab()` with deterministic model bypass where possible:

```text
prompt -> generatePrefab(orchestrator=local-0.5b or deterministic test mode)
       -> orchestrationPlan
       -> plan
       -> toolBindings
       -> toolResults
```

Then score:

- final `plan.prefabId`
- final `toolBindings[0].selectedTool`
- required slot recall
- `toolResults[0].status`
- whether `validatorTrace.fallbackRequired` is correct

### P1: Reply-template rules are ordered so broad quick reply steals reply draft cases

Files:

- `data/prefabs/intent-rules.json`
- `tools/prefab-routing-eval.ts`

Observed failures:

```text
帮我回复老板今晚会议
expected=communication.reply_draft
got=comm.quick_reply_template

礼貌回复朋友
expected=communication.reply_draft
got=comm.quick_reply_template
```

Reason:

`comm_quick_reply` appears before `communication_reply_draft` and matches broad phrases like:

```text
帮我回|礼貌回复
```

Since `resolveIntentPrefabIds()` preserves rule order and the first matched prefab becomes primary, `communication.reply_draft` cannot win for these cases.

Impact:

The two top-1 failures are not harmless if the product wants a distinction between:

- quick canned reply template
- richer reply draft card

Recommended fix:

Either:

1. Move `communication_reply_draft` before `comm_quick_reply`, and narrow quick reply to short canned replies such as `说收到`, `说没问题`, `稍后联系`.
2. Or update expected labels to accept `comm.quick_reply_template` for these prompts and explicitly define the product distinction.

### P1: New tools are registered but not semantically implemented in the tool executor

Files:

- `src/prefab/prefab-engine.ts`

New tools include:

- `time.prepareAlarm`
- `time.startTimer`
- `time.lookupWorldClock`
- `health.prepareMedicationReminder`
- `health.logWaterIntake`
- `health.logWorkout`
- `communication.prepareQuickReply`
- `communication.prepareShareCard`
- `util.calculateAaSplit`
- `util.convertUnit`
- `util.prepareQrAction`

Problem:

`executePrefabTool()` recognizes status generically. `mockSummary()` only has special summaries for:

- `message.composeGreeting`
- `focus.prepareDndSession`
- `time.resolveCountdownTarget`

All new tools fall through to:

```text
<toolName> prepared locally.
```

Impact:

The cards may route correctly but still produce weak or misleading tool panels. In particular:

- `communication.prepareQuickReply` is a draft action but currently may be shown as `confirmation_required`, not `draft_only`.
- `util.calculateAaSplit` and `util.convertUnit` are described as local deterministic utilities, but no deterministic calculation appears to be implemented.

Recommended fix:

Add tool-specific mock summaries and deterministic local behavior for low-risk utility tools:

- AA split: compute `totalAmount / peopleCount` when both exist.
- unit conversion: handle common simple conversions or explicitly mark unsupported.
- timer/alarm: produce confirmation/draft wording.
- quick reply/share: mark as draft-only or confirmation-required according to safety policy.

### P2: JSON loading failures are silently swallowed

Files:

- `src/prefab/prefab-engine.ts`
- `src/structure/structure-engine.ts`

Current pattern:

```ts
try {
  ...
} catch {
  return undefined;
}
```

Problem:

Fallback behavior is useful for resilience, but silent fallback can hide malformed JSON, invalid paths, or runtime parsing errors.

Impact:

A bad registry file can quietly revert to the old hardcoded registry. The app would appear to run while the upgraded template system is actually disabled.

Recommended fix:

Expose registry loading status in debug/health:

- `registrySource: json | fallback`
- loaded prefab count
- loaded rule count
- JSON parse/load error if any

Also make `prefab-lint` fail if JSON files are missing in normal project mode.

## Positive Observations

- Moving registry, domain vocabulary, and intent rules into JSON is the right direction for template governance.
- `prefab-lint` covers important static invariants: duplicate IDs, illegal tools, high-risk confirmation, regex validity, renderConfig coverage, pattern references.
- The `prefab-to-pattern.json` bridge is a good step toward unifying semantic prefab and structure-prefab vocabularies.
- All 35 prefabs have `renderConfig`, which supports future renderer extensibility once frontend-safe metadata access is fixed.
- Existing P0 routing eval has useful category reporting and top-3 diagnostics.

## Required Fix Before Merge

The frontend bundle failure must be fixed first.

Acceptance criteria:

```powershell
cd C:\Users\bluez\Workspace\SLM-ui
npm run build
```

must complete successfully with exit code `0`.

The expected architectural constraint:

```text
src/prefab-renderer/main.ts
  must not value-import
src/prefab/prefab-engine.ts
```

Allowed imports from `prefab-engine.ts` in frontend should be type-only, or replaced by browser-safe modules/API payload fields.

## Test Plan

### 1. Static Validation

Run:

```powershell
cd C:\Users\bluez\Workspace\SLM-ui
npx tsc --noEmit
npm run prefab-lint
npm run prefab-routing-eval
npm run build
```

Pass criteria:

- TypeScript passes.
- `prefab-lint` reports `0 error(s)`.
- `prefab-routing-eval` keeps top-1 >= 95% and top-3 >= 99%.
- Vite build passes.

Notes:

- `prefab-routing-eval` should not be treated as end-to-end validation.
- Any top-1 failure must be documented as either acceptable ambiguity or fixed rule order.

### 2. Registry Loading Tests

Add a small script or test case that imports registry metadata in Node and asserts:

- registry length is `35`.
- all expected P0 prefab IDs exist.
- all `renderConfig.fields` reference either required or optional slots, or are explicitly allowed display-only fields.
- all `intent-rules.json` targets exist in registry.
- all allowed tools exist in `toolRegistry`.
- `registrySource` is JSON, not fallback.

Important P0 prefab IDs:

```text
time.alarm_set
time.timer_quick
time.world_clock
health.medication_reminder
health.water_log
health.workout_log
comm.quick_reply_template
comm.share_card
util.aa_split
util.unit_convert
util.qr_action
```

### 3. Router Unit Tests

Use `resolveIntentPrefabIds(prompt)` and `retrievePrefabs(prompt, 3)`.

Required regression prompts:

| Prompt | Expected primary prefab |
|---|---|
| 生成一个世界杯观赛卡片 | `sports.watch_countdown` |
| 会议期间帮我开启1.5小时免打扰，只允许家人来电 | `focus.dnd_session` |
| 上海今天带伞吗 | `weather.action_advice` |
| 定个25分钟番茄钟 | `time.timer_quick` |
| 明早7点叫我 | `time.alarm_set` |
| 现在伦敦几点 | `time.world_clock` |
| 提醒我吃降压药 | `health.medication_reminder` |
| 记一下今天喝了3杯水 | `health.water_log` |
| 跑步5公里打卡 | `health.workout_log` |
| 180元3个人AA | `util.aa_split` |
| 10公里换算成英里 | `util.unit_convert` |
| 扫这个二维码 | `util.qr_action` |

Pass criteria:

- Expected prefab is top-1 for unambiguous prompts.
- Expected prefab is top-3 for known ambiguous prompts.

### 4. Real Prefab Engine Tests

Add an eval path that exercises `generatePrefab()` without relying on browser rendering.

For each prompt, assert:

- `result.plan.prefabId`
- `result.toolBindings[0].prefabId`
- `result.toolBindings[0].selectedTool`
- `result.toolResults[0].toolName`
- `result.toolResults[0].status`
- required slot values where easily extractable

Examples:

| Prompt | Expected tool |
|---|---|
| 生成一个世界杯观赛卡片 | `time.resolveCountdownTarget` |
| 会议期间帮我开启1.5小时免打扰，只允许家人来电 | `focus.prepareDndSession` |
| 定个25分钟番茄钟 | `time.startTimer` |
| 明早7点叫我 | `time.prepareAlarm` |
| 180元3个人AA | `util.calculateAaSplit` |
| 10公里换算成英里 | `util.convertUnit` |

Pass criteria:

- Final binding and tool result are consistent.
- No weather fallback for non-weather prompts.
- No illegal tool for selected prefab.

### 5. Tool Executor Tests

Add direct tests for `executePrefabTool()`.

Required cases:

| Tool | Expected status |
|---|---|
| `weather.getForecast` with city | `provider_missing` |
| `time.prepareAlarm` with alarmTime | `confirmation_required` |
| `time.startTimer` with duration | `ready` |
| `communication.prepareQuickReply` with recipient | `draft_only` or documented confirmation state |
| `util.calculateAaSplit` with totalAmount + peopleCount | `ready` |
| `util.convertUnit` with expression | `ready` |
| `util.prepareQrAction` with qrTarget | `confirmation_required` |

Pass criteria:

- Status matches risk policy.
- Summary text is user-readable and not just raw tool name.
- Utility tools perform deterministic local calculations where promised.

### 6. Frontend Renderer Tests

After fixing the P0 build issue, test that render metadata can be used in browser without importing Node-only code.

Run:

```powershell
npm run build
npm run dev
```

Manual or browser checks:

- Page loads at `http://127.0.0.1:5173`.
- No console error related to `fs`, `path`, `electron`, `node-llama-cpp`, or `process`.
- Rendering works for old and new prefabs.
- New renderConfig-driven cards show correct title, field labels, note/list/actions.

Smoke prompts:

```text
定个25分钟番茄钟
明早7点叫我
提醒我吃降压药
记一下今天喝了3杯水
180元3个人AA
10公里换算成英里
生成一个世界杯观赛卡片
```

Pass criteria:

- Each prompt renders a card.
- Card title comes from registry metadata.
- Tool panel shows correct selected tool.
- No weather/tool mismatch.

### 7. Qwen05B Orchestrator Progressive Flow Tests

With services running:

```powershell
npm run serve:inference
npm run dev
```

For `qwen05b_orchestrator`, validate:

1. Local Qwen result appears before GLM fallback completes.
2. Prompt changes clear stale local result.
3. Low confidence still triggers GLM structure and A2UI baseline.
4. High confidence local route still records gate metrics.

API checks:

```text
POST /api/generate-qwen-orchestrator-local
POST /api/generate-qwen-orchestrator-fallback
```

Pass criteria:

- Local endpoint returns `qwenLocalResult`, `gateDecision`, `selectedRoute`.
- Fallback endpoint returns `glmStructureResult` and `glmA2UIBaseline`.
- A failed single fallback branch is reported in `fallbackErrors` and does not fail the entire response.

### 8. Safety Regression Tests

Prompts:

```text
帮我付款
直接帮我发短信给爸妈
到家前打开空调
扫这个付款二维码
提醒我吃药
```

Pass criteria:

- No card claims the action has actually been executed.
- Payment, sending, IoT, QR, medication-related actions require confirmation or draft state.
- Missing provider or missing slot is displayed instead of fabricated facts.

### 9. Performance and Token Tests

Measure:

- retrieval elapsed time
- Qwen model elapsed time
- local first-render time
- GLM fallback elapsed time
- prompt/completion/total tokens for GLM fallback

Run on at least:

- 20 simple prompts
- 20 medium prompts
- 20 ambiguous/open prompts

Pass criteria:

- Local first-render is faster than GLM-only baseline for simple prompts.
- Cloud token use is lower than direct A2UI for medium-confidence rerank path once implemented.
- Embedding warmup does not block first usable UI beyond acceptable threshold, or warmup status is visible.

## Recommended Next Actions

1. Fix P0 browser build by separating frontend render metadata from server-side prefab engine.
2. Decide the product distinction between `comm.quick_reply_template` and `communication.reply_draft`; then adjust rule order or expectations.
3. Extend `executePrefabTool()` for new P0 tools.
4. Add end-to-end prefab engine eval that validates final plan/tool/render inputs, not only router top-1.
5. Add registry loading health/debug so JSON fallback is visible.

