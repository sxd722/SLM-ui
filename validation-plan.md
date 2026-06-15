# SLM-ui 验证计划：300M 内模型通过 A2UI 完成 intent -> 可交互卡片 UI

## 1. 背景与核心假设

本验证计划用于快速判断以下猜想是否成立：

> 一个 300M ROM 以内的小模型，或同等 ROM 大小的 BERT / MLP 模型，可以通过 A2UI 完成 intent -> UI 的生成工作。生成产物是一组可交互、可切换的卡片 widget 集合，并且端到端速度远快于标准 LLM GenUI 路径。

本计划刻意避免让小模型直接生成 React、HTML 或任意 UI 代码。第一版只验证受控业务域中的结构化预测能力：

```text
用户 intent
  -> 小模型预测 domain / flow / slots
  -> A2UI DSL
  -> deterministic card renderer
  -> 可交互卡片 UI
```

核心思想是：小模型负责“选择和填槽”，确定性渲染器负责“生成和交互”。这样可以在只有 CPU / 核显的机器上快速验证，并把 GPT / LLM token 消耗限制在小规模对照实验中。

## 2. 最小可验证命题

第一版验证的命题限定为：

1. 在 8-12 个受控业务域内，小模型可以将自然语言 intent 映射为稳定的 A2UI 中间表示。
2. A2UI renderer 可以将中间表示渲染为一组卡片 widget，并支持卡片间跳转、动作触发和状态更新。
3. 该路径在本地 CPU 上的端到端延迟显著低于标准 LLM GenUI。
4. 小模型路径在推理阶段不消耗 GPT / LLM token。

第一版不验证：

1. 开放世界任意 UI 生成。
2. 复杂视觉设计能力。
3. 长上下文、多轮规划、跨应用自动化。
4. 小模型直接输出完整前端代码。

## 3. 系统架构

推荐实现四层：

```text
intent input
  -> intent parser / model runner
  -> A2UI spec builder
  -> card renderer
  -> benchmark harness
```

### 3.1 Intent Parser / Model Runner

输入用户自然语言，输出结构化 intent frame：

```json
{
  "domain": "travel",
  "flow": "flight_search_checkout",
  "slots": {
    "from": "上海",
    "to": "深圳",
    "date": "明天"
  }
}
```

### 3.2 A2UI Spec Builder

根据 `domain`、`flow`、`slots` 查表生成 A2UI DSL。该层不调用 LLM，不做自由生成。

### 3.3 Card Renderer

将 A2UI DSL 渲染为可交互卡片集合。每张卡片都有固定类型、字段、动作和状态转移。

### 3.4 Benchmark Harness

统一评估小模型路径和 LLM GenUI 对照路径：

1. 准确率：domain / flow / slot。
2. 渲染成功率：A2UI schema valid + renderer no error。
3. 交互成功率：预期动作和卡片跳转可执行。
4. 延迟：p50 / p95 / p99。
5. Token 消耗：小模型路径为 0，LLM 对照组按调用统计。

## 4. A2UI DSL v0

第一版 A2UI DSL 应保持足够窄，避免把问题重新变成开放式 UI 生成。

### 4.1 顶层结构

```json
{
  "version": "0.1",
  "screen": "travel.flight_search_checkout",
  "startCard": "search_form",
  "state": {
    "from": "上海",
    "to": "深圳",
    "date": "明天"
  },
  "cards": []
}
```

### 4.2 Card 结构

```json
{
  "id": "search_form",
  "type": "form",
  "title": "航班搜索",
  "fields": [
    {
      "key": "from",
      "label": "出发地",
      "widget": "text",
      "required": true
    }
  ],
  "actions": [
    {
      "id": "search",
      "label": "搜索",
      "kind": "navigate",
      "target": "result_list"
    }
  ]
}
```

### 4.3 v0 Card 类型

只实现以下 6 类卡片：

| Card type | 用途 |
| --- | --- |
| `form` | 输入和编辑 slot |
| `summary` | 展示当前状态摘要 |
| `list` | 展示候选结果 |
| `detail` | 展示单个对象详情 |
| `confirm` | 二次确认 |
| `success` | 展示完成态 |

### 4.4 v0 Action 类型

只实现以下 5 类动作：

| Action kind | 用途 |
| --- | --- |
| `navigate` | 切换到目标卡片 |
| `update_state` | 更新本地状态 |
| `select_item` | 从列表中选择对象 |
| `submit` | 提交当前 flow |
| `reset` | 回到起始状态 |

## 5. 数据集构造

第一版不使用 GPT 批量造数。使用模板 + slot 字典生成数据，保证成本低、标签准确、可重复。

### 5.1 受控业务域

默认使用 10 个业务域：

| Domain | Flow 示例 |
| --- | --- |
| `weather` | 查询城市天气 |
| `travel` | 航班搜索和预订 |
| `hotel` | 酒店搜索和预订 |
| `food` | 点餐和提交订单 |
| `shopping` | 商品搜索和下单 |
| `calendar` | 创建日程 |
| `todo` | 创建待办 |
| `support` | 创建客服工单 |
| `settings` | 修改应用设置 |
| `finance` | 查询账单或消费记录 |

### 5.2 每个域的样本规模

第一版建议：

1. 每个 domain 2-3 个 flow。
2. 每个 flow 20-50 条模板变体。
3. 总样本量 800-1500 条。
4. train / dev / test = 70% / 15% / 15%。

### 5.3 样本格式

```json
{
  "id": "travel.flight_search_checkout.0001",
  "text": "帮我订一张明天从上海到深圳的机票",
  "gold": {
    "domain": "travel",
    "flow": "flight_search_checkout",
    "slots": {
      "from": "上海",
      "to": "深圳",
      "date": "明天"
    }
  }
}
```

### 5.4 Slot 字典

为每个 slot 准备有限枚举：

| Slot | 示例 |
| --- | --- |
| `city` | 上海、北京、深圳、杭州、成都 |
| `date` | 今天、明天、周五、下周一 |
| `time` | 上午、下午、晚上、9 点、18 点 |
| `category` | 川菜、咖啡、酒店、数码、服装 |
| `price_range` | 100 元以内、200-500 元、1000 元以上 |
| `priority` | 低、中、高 |

## 6. 模型路线

第一版按三档模型逐步验证，先跑通端到端，再追求更高准确率。

### 6.1 规则 Baseline

目的：验证 A2UI renderer、数据集和 benchmark 是否可用。

实现方式：

1. 关键词匹配 domain。
2. 关键词和模板匹配 flow。
3. 正则或枚举匹配 slots。

期望：

1. 零训练成本。
2. 延迟接近 0。
3. 在模板数据上可达到较高准确率。

### 6.2 MLP Baseline

目的：验证极小模型是否足以完成受控 intent -> flow 预测。

推荐输入：

1. TF-IDF word n-gram。
2. char n-gram。
3. 或固定 sentence embedding。

推荐输出：

1. `domain_id` 分类。
2. `flow_id` 分类。
3. slot 仍可先用规则抽取。

期望：

1. 模型体积通常小于 10MB。
2. CPU 推理 p50 小于 10ms。
3. flow accuracy 达到 90% 以上。

### 6.3 BERT / TinyBERT / MiniLM

目的：验证更接近 300M ROM 上限的小模型路线。

推荐模型：

1. TinyBERT。
2. MiniLM。
3. DistilBERT。
4. 任一可导出 ONNX 且 INT8 量化后小于 300MB 的中文 encoder。

推荐任务头：

1. domain classification。
2. flow classification。
3. token classification for slots。

部署方式：

1. 导出 ONNX。
2. 使用 ONNX Runtime CPU Execution Provider。
3. 使用动态量化 INT8。

期望：

1. 量化后模型小于 300MB。
2. CPU 推理 p50 小于 80ms。
3. flow accuracy 达到 92%-95%。
4. slot F1 达到 85%-90%。

## 7. LLM GenUI 对照组

LLM 对照组只用于少量 benchmark，不用于批量生成数据。

### 7.1 对照方式

对每条 intent，要求 LLM 输出同一份 A2UI DSL，而不是 React 代码：

```text
Given the user intent, output an A2UI JSON object conforming to schema v0.
Do not include explanation.
Intent: ...
```

这样可以降低 token 消耗，并避免把对照组失败归因于前端代码生成细节。

### 7.2 样本数量

建议两档：

1. `smoke`: 30 条。
2. `formal`: 100 条。

不做自动重试。若输出 JSON 无法解析或 schema invalid，计为失败。

### 7.3 记录指标

每条记录：

1. input tokens。
2. output tokens。
3. total tokens。
4. latency_ms。
5. json_parse_success。
6. schema_valid。
7. render_success。
8. interaction_success。

## 8. Benchmark 指标

### 8.1 准确率指标

| Metric | 定义 | v0 通过标准 |
| --- | --- | --- |
| domain accuracy | domain 完全匹配 | >= 95% |
| flow accuracy | flow 完全匹配 | >= 90% |
| slot precision / recall / F1 | slot key/value 抽取质量 | F1 >= 85% |
| exact frame match | domain + flow + slots 全部正确 | >= 80% |

### 8.2 UI 指标

| Metric | 定义 | v0 通过标准 |
| --- | --- | --- |
| schema valid rate | A2UI JSON 通过 schema 校验 | >= 98% |
| render success rate | renderer 无异常 | >= 98% |
| interaction graph pass rate | startCard 和 action target 可达 | >= 95% |
| submit path pass rate | 可走到完成态 | >= 90% |

### 8.3 性能指标

| Path | p50 目标 | p95 目标 |
| --- | --- | --- |
| rule A2UI | < 5ms | < 20ms |
| MLP A2UI | < 10ms | < 30ms |
| BERT ONNX INT8 A2UI | < 80ms | < 200ms |
| LLM GenUI | 记录实测 | 记录实测 |

### 8.4 成本指标

| Path | Token 消耗 |
| --- | --- |
| rule / MLP / BERT A2UI | 0 |
| LLM GenUI | 仅 30-100 条对照样本 |

## 9. 实验流程

### Phase 0：项目骨架

创建最小目录：

```text
SLM-ui/
  validation-plan.md
  data/
    intents.jsonl
    splits/
  schemas/
    a2ui.schema.json
  src/
    a2ui/
    data_gen/
    models/
    renderer/
    benchmark/
  reports/
```

### Phase 1：A2UI 与 Renderer

1. 实现 A2UI schema v0。
2. 实现 6 类 card renderer。
3. 实现 5 类 action。
4. 实现 schema 校验。
5. 实现 interaction graph 校验。

验收：手写 10 个 A2UI spec 均可渲染并完成交互路径。

### Phase 2：数据生成

1. 为 10 个 domain 定义 flow。
2. 为每个 flow 定义模板。
3. 为 slots 定义枚举字典。
4. 生成 800-1500 条样本。
5. 固定随机种子切分 train / dev / test。

验收：每条样本有 text、gold.domain、gold.flow、gold.slots。

### Phase 3：规则 Baseline

1. 实现关键词 domain 分类。
2. 实现 flow 匹配。
3. 实现 slot 抽取。
4. 输出 intent frame。
5. 接入 A2UI spec builder。

验收：端到端 benchmark 可以跑完，生成第一版报告。

### Phase 4：MLP Baseline

1. 使用 scikit-learn 或等价轻量实现。
2. 输入使用 TF-IDF word / char n-gram。
3. 训练 domain classifier 和 flow classifier。
4. slot 暂用规则抽取。
5. 保存模型和向量器。

验收：flow accuracy >= 90%，p50 < 10ms。

### Phase 5：BERT / TinyBERT

1. 选择小型中文 encoder。
2. 训练 domain / flow 分类头。
3. 可选训练 slot token classification。
4. 导出 ONNX。
5. 动态量化 INT8。
6. 用 ONNX Runtime CPU 跑 benchmark。

验收：模型文件小于 300MB，p50 < 80ms，flow accuracy >= 92%。

### Phase 6：LLM GenUI 对照

1. 固定 30 条 smoke 样本。
2. 使用同一 schema prompt。
3. 记录 token、latency、schema valid、render success。
4. 可选扩展到 100 条 formal 样本。

验收：生成对照报告，证明小模型路径在延迟和 token 成本上明显更优。

## 10. 验收标准

实验支持原始猜想的最低标准：

1. MLP 或 BERT 路径端到端 p50 小于 100ms。
2. 小模型路径推理阶段 LLM token 消耗为 0。
3. flow accuracy 大于等于 90%。
4. slot F1 大于等于 85%。
5. A2UI schema valid rate 大于等于 98%。
6. render success rate 大于等于 98%。
7. interaction graph pass rate 大于等于 95%。
8. LLM GenUI 对照组 latency 明显高于小模型路径，且存在 token 成本。

若规则 baseline 已经达到大部分 UI 和性能指标，也可以作为“受控 A2UI 架构有效”的早期证据，但不能单独证明“小模型有效”。

## 11. 最小实现建议

### 11.1 首选技术栈

为降低环境成本，第一版建议：

1. Python：数据生成、训练、benchmark。
2. scikit-learn：MLP / 线性分类器 baseline。
3. ONNX Runtime：BERT / TinyBERT CPU 推理。
4. TypeScript 或 Python：A2UI schema 与 renderer 均可。
5. 若需要可视化 demo，再加一个简单 Web renderer。

### 11.2 最小脚本

```text
python -m src.data_gen.generate
python -m src.benchmark.run --model rules
python -m src.models.train_mlp
python -m src.benchmark.run --model mlp
python -m src.models.export_bert_onnx
python -m src.benchmark.run --model bert_onnx
python -m src.benchmark.run_llm_baseline --sample-size 30
```

### 11.3 最小报告输出

```json
{
  "model": "mlp",
  "model_size_mb": 8.4,
  "sample_count": 225,
  "domain_accuracy": 0.97,
  "flow_accuracy": 0.93,
  "slot_f1": 0.87,
  "schema_valid_rate": 1.0,
  "render_success_rate": 1.0,
  "interaction_graph_pass_rate": 0.98,
  "latency_ms": {
    "p50": 6.1,
    "p95": 18.4
  },
  "llm_tokens": 0
}
```

## 12. 时间预算

推荐 3 天完成第一轮验证：

| 时间 | 目标 |
| --- | --- |
| Day 1 | A2UI schema、renderer、模板数据、规则 baseline |
| Day 2 | MLP baseline、benchmark、第一版报告 |
| Day 3 | BERT / TinyBERT ONNX INT8、LLM 对照组、最终报告 |

如果时间只有半天，执行压缩版：

1. 只做 5 个 domain。
2. 每个 domain 1 个 flow。
3. 总样本 200-300 条。
4. 只实现规则 baseline + MLP。
5. LLM 对照只跑 30 条。

## 13. 风险与降级方案

| 风险 | 影响 | 降级方案 |
| --- | --- | --- |
| BERT 训练或导出耗时 | 第三天无法完成 | 先交付 MLP + 规则 baseline，BERT 作为扩展 |
| slot 抽取 F1 不达标 | exact frame match 偏低 | 第一版 slot 用规则，BERT 只做 domain / flow |
| LLM 对照成本高 | token 消耗超预算 | 固定 30 条 smoke，不重试 |
| renderer 复杂度膨胀 | 偏离验证目标 | 只保留 6 类 card 和 5 类 action |
| 开放意图泛化不足 | 结论边界变窄 | 明确结论限定在受控业务域 |

## 14. 后续扩展

第一版通过后，再考虑扩展：

1. 增加更多 domain 和 flow。
2. 从模板数据过渡到真实用户日志。
3. 引入检索：intent -> flow candidate -> rerank。
4. 加入多轮状态更新。
5. 让小 GPT 只生成 slots 或 action plan，而不是完整 UI。
6. 使用离线蒸馏数据提升小模型泛化。
7. 引入真实前端 renderer，并采集用户交互耗时。

## 15. 最终结论模板

实验报告可以按以下格式给出结论：

```text
在 10 个受控业务域、N 条测试样本上，MLP / BERT A2UI 路径达到：
- flow accuracy: X%
- slot F1: Y%
- schema valid rate: Z%
- render success rate: Z%
- interaction graph pass rate: Z%
- p50 latency: A ms
- p95 latency: B ms
- LLM token cost: 0

LLM GenUI 对照组在 30/100 条样本上达到：
- schema valid rate: X%
- render success rate: Y%
- p50 latency: A ms
- p95 latency: B ms
- average tokens per request: T

因此，在受控业务域内，300M 以内模型通过 A2UI 结构化预测完成可交互卡片 UI 生成是可行的，并且在延迟和 token 成本上显著优于标准 LLM GenUI 路径。
```
