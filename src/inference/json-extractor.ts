export function stripCodeFences(text: string): string {
  return text.replace(/```(?:json)?/gi, '```').split('```').filter(Boolean).join('\n').trim();
}

export function extractFirstJsonObject(text: string): string {
  const cleaned = stripCodeFences(text);
  const start = cleaned.indexOf('{');
  if (start < 0) {
    throw new Error('no JSON object found in model output');
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return cleaned.slice(start, i + 1);
      }
    }
  }

  throw new Error('unterminated JSON object in model output');
}

export function safeJsonParse<T>(input: string): T {
  return JSON.parse(input) as T;
}

