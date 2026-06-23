The following A2UI JSON failed validation.
Fix only the JSON so it conforms to A2UI v0.1 and preserves the user intent.
Return JSON only.

The corrected object must contain only these top-level keys: version, screen, startCard, state, cards.
Every action must include `id`, `label`, and `kind`.
Every card must include `id`, `type`, and `title`.

If the error mentions "unterminated JSON" or the output was truncated, the previous output hit the token limit. In that case, REDUCE the output: keep at most 2-3 cards, use concise field/item labels, and drop verbose sample data. A short, complete, valid JSON is strictly better than a long, truncated one.

Intent:
{{intent}}

Validation errors:
{{errors}}

Invalid JSON:
{{json}}
