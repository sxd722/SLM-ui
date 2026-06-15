The following A2UI JSON failed validation.
Fix only the JSON so it conforms to A2UI v0.1 and preserves the user intent.
Return JSON only.

The corrected object must contain only these top-level keys: version, screen, startCard, state, cards.
Every action must include `id`, `label`, and `kind`.
Every card must include `id`, `type`, and `title`.

Intent:
{{intent}}

Validation errors:
{{errors}}

Invalid JSON:
{{json}}
