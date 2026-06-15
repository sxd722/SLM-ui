# A2UI Scoring Subsystem Plan

## Goal

Build a feedback loop where human labels calibrate the scoring skill, and model scoring can be compared against deterministic checks plus human judgment.

## Subsystems

1. Case generation
   - Input: intent + generated A2UI JSONL.
   - Output: `data/eval-cases/*.jsonl` with stable `id`, `intent`, `a2ui`, and optional generator metadata.

2. Deterministic evaluation
   - Existing path: schema validation, graph reachability, render success, screenshot, spreadsheet.
   - Purpose: catch hard failures before subjective scoring.

3. Human annotation
   - Annotators label 5 dimensions and final pass/fail.
   - Store labels as JSONL in `data/annotations/human-labels.jsonl`.
   - Each case should receive at least 2 labels before it is used for calibration.

4. Few-shot selection
   - Select balanced examples across high, medium, and low scores.
   - Prefer examples with clear rationales and annotator agreement.
   - Output: `skills/a2ui-scoring/references/fewshots.jsonl`.

5. Model scoring
   - Read `skills/a2ui-scoring/SKILL.md`.
   - Read selected few-shots.
   - Score each case with an OpenAI-compatible Chat Completions model.
   - Save `model_score`, dimension scores, rationale, and fixes beside deterministic metrics.

6. Calibration report
   - Compare model scores with human labels.
   - Track MAE, pass/fail agreement, and dimension-level disagreement.
   - Review worst disagreements to update rubric or few-shot set.

## Labeling Cadence

- Round 0: label 20 cases manually to seed few-shots.
- Round 1: score 100 cases with the model, manually inspect 20 high-disagreement cases.
- Round 2: update few-shots and rubric, rerun model scoring.
- Graduation: use model scoring for broad regression when pass/fail agreement with humans is >= 85%.

## Annotation Guidelines

- Judge the A2UI artifact, not the generator.
- Prefer concrete missing-step comments over vague quality comments.
- Keep rationales short enough to fit few-shot prompts.
- Mark a case `usable: false` if it cannot complete the user's task, even if it renders.

