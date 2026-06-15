---
name: a2ui-scoring
description: Score A2UI intent-to-card-UI outputs using a stable rubric, few-shot human labels, and JSON-only model judgments.
---

# A2UI Scoring Skill

Use this skill to judge whether an A2UI JSON spec correctly turns a user intent into a usable H5 card UI.

## Inputs

You will receive:

- `intent`: original user request.
- `a2ui`: rendered UI spec, including cards, fields, actions, state, and flow.
- Optional `deterministic`: schema, graph, render, and interaction checks.
- Optional `fewshots`: human-labeled examples.

Do not score the model that generated the A2UI. Score only the A2UI artifact.

## Output

Return JSON only. Do not include markdown or extra text.

```json
{
  "score": 0,
  "dimensions": {
    "intent_alignment": 0,
    "task_completeness": 0,
    "interaction_quality": 0,
    "information_architecture": 0,
    "render_readiness": 0
  },
  "pass": false,
  "severity": "blocker",
  "rationale": ["short reason"],
  "fixes": ["short fix"]
}
```

## Rubric

Total score is 100.

| Dimension | Points | What to judge |
| --- | ---: | --- |
| `intent_alignment` | 25 | The UI matches the user's domain, goal, constraints, entities, and slots. |
| `task_completeness` | 25 | The flow includes enough cards to complete the task from start to finish. |
| `interaction_quality` | 20 | Actions are clear, reachable, reversible where needed, and lead to sensible next cards. |
| `information_architecture` | 15 | Cards are appropriately separated, named, and not overloaded or under-specified. |
| `render_readiness` | 15 | The spec is practical for deterministic H5 rendering, with valid fields, lists, actions, and state. |

## Severity

- `pass`: score >= 85 and no blocking issue.
- `minor`: score 70-84, usable with small fixes.
- `major`: score 50-69, partially usable but missing important behavior or information.
- `blocker`: score < 50, invalid, unrelated, impossible to render, or cannot complete the task.

## Scoring Rules

- Penalize heavily if the A2UI does not match the intent domain or main task.
- Penalize missing required slots even if the UI renders.
- Penalize action targets that are unclear, dead-ended, or skip necessary confirmation.
- Reward compact flows when the task is simple.
- Do not require visual polish beyond what the A2UI schema can express.
- If deterministic checks report schema or graph failure, `render_readiness` must be <= 5.
- If rendering failed, total score must be <= 60.
- If the start card is missing, total score must be <= 40.
- If the spec is unrelated to intent, total score must be <= 30.

## Few-shot Use

Use few-shot examples as calibration, not as exact templates. Match their grading strictness:

- High scores require intent fit, complete flow, sensible interaction, and renderable structure.
- Medium scores may render but miss a task step or constraint.
- Low scores are reserved for invalid, unrelated, or unusable specs.

