# 模板升级改动总结（Phase A + Phase B）

> 本文记录当前工作区**尚未提交**的全部改动，对应《模板升级策略》的 Phase A 与 Phase B 两期落地。
> 验证状态：`tsc --noEmit` 通过 · `prefab-lint` 0 error/0 warning · 路由评测 **98.3% top-1 / 100% top-3**（115 用例）。

---

## 一、背景与目标

端侧 0.5B 模板路径生成的 UI 覆盖场景不足，与 GLM 直接走 A2UI 有差距。本次升级的思路：

1. **Phase A**：把写死在 TS 里的领域词汇/意图规则/registry 外置为可配置 JSON，补齐 P0 高需求域（时间/健康/通讯/工具）的业务 prefab。
2. **Phase B**：把整个 registry 全数据化、统一两套模板词汇表、renderer 去 switch 化、建可回归的路由评测集。

设计原则：端侧只做"选对结构 + 填对槽 + 判断是否上云"，开放创作仍交 GLM；所有外部数据走 data handle/tool，缺失显示占位态；现有 prefabId 全部保留，向后兼容。

---

## 二、改动文件清单

### 新增文件（9 个）

| 文件 | 大小 | 作用 |
| --- | --- | --- |
| `data/prefabs/domain-vocab.json` | 4.6 KB | 统一领域/任务/UI 词汇表（18 domain + 14 task + 7 uiIntent + 3 promptClass），消除原 4 份重复 regex |
| `data/prefabs/intent-rules.json` | 5.1 KB | 单一 intent override 规则表（25 条，含 P0 新域），替代 `inferOrchestrationItems`/`mergeExplicitIntentItems` 里写死的 regex |
| `data/prefabs/registry-base.json` | 19.1 KB | 24 个基础 prefab 定义（含 renderConfig） |
| `data/prefabs/registry-additions.json` | 9.5 KB | 11 个 P0 业务 prefab 定义（时间/健康/通讯/工具域，含 renderConfig） |
| `data/prefabs/prefab-to-pattern.json` | 2.4 KB | prefabId ↔ UIPatternId 映射（35 prefab + 5 bundle 全覆盖） |
| `data/eval/p0-prefab-routing.jsonl` | 13.9 KB | 路由评测集（115 条：正例 + 相邻混淆 + 缺槽，覆盖全部 35 prefab） |
| `tools/prefab-lint.ts` | — | 模板治理脚本：校验 prefabId 唯一、tool 合法、高风险必确认、规则/词汇 regex 合法、pattern 映射引用存在、renderConfig 覆盖 |
| `tools/prefab-routing-eval.ts` | — | 路由评测 runner：top-1/top-3/recall + 分类统计 + 失败明细 |
| `TEMPLATE-UPGRADE-CHANGES.md` | — | 本文档 |

### 修改文件（4 个，+398 / −156 行）

| 文件 | 改动要点 |
| --- | --- |
| `src/prefab/prefab-engine.ts` | 见下方 §三 |
| `src/prefab-renderer/main.ts` | 见下方 §四 |
| `src/structure/structure-engine.ts` | 见下方 §五 |
| `package.json` | 新增 `prefab-lint`、`prefab-routing-eval` 两个 npm script |

---

## 三、`src/prefab/prefab-engine.ts` 改动

### 类型扩展
- 新增 `RenderConfig` 接口（`tone / fields / fieldLabels / note / actions / list`）。
- `PrefabDefinition` 增加可选 `renderConfig?: RenderConfig`。

### 工具体系（P0 新增 11 个 tool）
- `ToolName` 联合扩展：`time.prepareAlarm`、`time.startTimer`、`time.lookupWorldClock`、`health.prepareMedicationReminder`、`health.logWaterIntake`、`health.logWorkout`、`communication.prepareQuickReply`、`communication.prepareShareCard`、`util.calculateAaSplit`、`util.convertUnit`、`util.prepareQrAction`。
- `toolRegistry` 同步新增 11 个 tool 定义（含 riskLevel / requiresConfirmation）。
- `allowedToolsForPrefab` 从内部函数改为 `export`，并扩展 11 个新 prefab 的 tool 绑定。

### Registry 全数据化（Phase B）
- 新增 `RegistryEntryJson` 类型 + `normalizeRegistryEntry()` + `loadRegistryFromJson()`：从 `registry-base.json` + `registry-additions.json` 合并加载，保留 `renderConfig`。
- `export const registry` 改为：JSON 加载优先，缺失时才 fallback 到原硬编码 `prefab(...)` 数组（向后兼容）。
- 新增导出 `renderConfigForPrefab(prefabId)` 和 `titleForPrefab(prefabId)`，供 renderer 使用。

### 匹配/路由机制升级
- 新增 `resolveIntentPrefabIds(prompt)` 并 `export`：从 `intent-rules.json` 编译规则（含 disambiguator），返回命中 prefabId 列表。
- `inferOrchestrationItems` / `mergeExplicitIntentItems` 改为调用 `resolveIntentPrefabIds`，**消除两段重复 regex**（原 DRY 违规）。JSON 缺失时 fallback 到原硬编码逻辑。
- `analyzeQueryFacets` 改为从 `domain-vocab.json` 编译 facet regex bank；JSON 缺失时 fallback 到原硬编码逻辑。
- **关键 bug 修复**：原 `readPrefabsJson` 用 `require('node:fs')`，在项目 `"type":"module"` 下 `require` 为 undefined，异常被 `catch{}` 静默吞掉 → 所有 JSON 数据静默失效。改为 ESM `import fs` + `createRequire`，并保留 `path`/`fs` 的正确导入。

### Slot 抽取器
- `inferSlot` 新增 P0 slot 的正则抽取器：`alarmTime / alarmLabel / repeatMode / timerLabel / medicationName / doseTime / doseAmount / amount / unit / goal / activity / steps / calories / template / shareContent / channel / totalAmount / peopleCount / expression / fromUnit / toUnit / qrTarget / timezone`。

---

## 四、`src/prefab-renderer/main.ts` 改动（renderer 去 switch 化）

- 导入 `renderConfigForPrefab`、`titleForPrefab`（值导入）与 `RenderConfig`（类型）。
- **`renderPrefab` 的 ~80 行 `if(plan.prefabId===...)` 链替换为单一 `renderPrefabFromConfig(plan, common, extra)`**：按 `renderConfig.tone` 选卡片色、按 `renderConfig.fields` 数据驱动生成字段行、按 `note/list/actions` 生成对应区块。
- 新增 `FIELD_LABEL_DEFAULTS` 字段中文标签默认表 + `fieldLabel(config, key)`，支持 `renderConfig.fieldLabels` 覆盖。
- `titleFor` 从硬编码 28 项 map 改为优先读 `titleForPrefab`（registry title），缺失才用 `slots.topic`。
- `defaultToolForPrefab` map 同步扩展 11 个 P0 prefab。
- 净效果：**新增 prefab 时 renderer 零改动**，renderConfig 在 JSON 里声明即可。

---

## 五、`src/structure/structure-engine.ts` 改动（统一两套词汇表）

- 新增 `import path`、`import fs`。
- 新增 `PrefabPatternMap` 类型 + 缓存的 `prefabPatternMap()` 加载器（读 `prefab-to-pattern.json`）。
- 新增 `export function uiPatternIdForPrefab(prefabId, bundleId?)`：按 prefabId → bundleId 顺序查映射，统一了 prefab-engine 的 prefabId 与 structure-engine 的 UIPatternId 两套原本独立的词汇表。

---

## 六、新增业务 prefab（P0，共 11 个）

| 域 | prefabId | tool | 典型场景 |
| --- | --- | --- | --- |
| 时间 | `time.alarm_set` | `time.prepareAlarm` | 闹钟确认卡 |
| 时间 | `time.timer_quick` | `time.startTimer` | 番茄钟/短倒计时 |
| 时间 | `time.world_clock` | `time.lookupWorldClock` | 世界时钟 |
| 健康 | `health.medication_reminder` | `health.prepareMedicationReminder` | 服药提醒 |
| 健康 | `health.water_log` | `health.logWaterIntake` | 喝水打卡 |
| 健康 | `health.workout_log` | `health.logWorkout` | 运动打卡 |
| 通讯 | `comm.quick_reply_template` | `communication.prepareQuickReply` | 快捷回复草稿 |
| 通讯 | `comm.share_card` | `communication.prepareShareCard` | 分享确认卡 |
| 工具 | `util.aa_split` | `util.calculateAaSplit` | AA 分账（纯本地计算） |
| 工具 | `util.unit_convert` | `util.convertUnit` | 单位换算 |
| 工具 | `util.qr_action` | `util.prepareQrAction` | 扫码动作 |

registry 现共 **35 个 prefab**（24 base + 11 additions），全部带 renderConfig。

---

## 七、验证命令

```bash
npx tsc --noEmit                 # 类型检查：通过
npm run prefab-lint              # 模板治理：0 error / 0 warning
npm run prefab-routing-eval      # 路由评测：98.3% top-1 / 100% top-3
```

评测覆盖 115 条 prompt（正例 109 + 相邻混淆 6）。剩余 2 条"失败"是 `comm.quick_reply_template` ↔ `communication.reply_draft` 的真实歧义（均合理），已标记为 `confused` 且期望值在 top-3 内。

---

## 八、向后兼容与风险

- 现有 24 个 prefabId 全部保留，旧评测基线不受影响。
- 所有 JSON 加载失败时（文件缺失）自动 fallback 到原始硬编码逻辑，不会崩溃。
- 不伪造真实数据：天气/价格/比分/支付/车辆走 data handle/tool，缺失显示占位态。
- 未删任何磁盘文件；`models/`、`data/generated/` 仍按 `.gitignore` 排除。

---

## 九、后续（Phase C，未实现）

1. 三档 gate（high 本地直渲 / medium 云端仅 rerank / low 云端生成）+ `/api/generate-qwen-orchestrator-rerank` 轻量接口。
2. P1/P2 域 prefab 补全（购物/媒体/家居/财务/监控/安全/工作台）。
3. teacher trace 清洗 → SFT/DPO 数据。
