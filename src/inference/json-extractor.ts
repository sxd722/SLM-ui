export function stripCodeFences(text: string): string {
  return text.replace(/```(?:json)?/gi, '```').split('```').filter(Boolean).join('\n').trim();
}

/**
 * Attempt to repair a truncated JSON object by closing open braces/brackets and
 * trimming any dangling partial key/value. Used when the model output was cut
 * off mid-object (e.g. hit max_tokens). Best-effort: returns the repaired
 * string (which may still fail JSON.parse) or throws if unrepairable.
 */
function countOpenDepth(body: string): { objDepth: number; arrDepth: number; inString: boolean } {
  let objDepth = 0;
  let arrDepth = 0;
  let inString = false;
  let escaped = false;
  for (const ch of body) {
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') objDepth += 1;
    else if (ch === '}') objDepth -= 1;
    else if (ch === '[') arrDepth += 1;
    else if (ch === ']') arrDepth -= 1;
  }
  return { objDepth, arrDepth, inString };
}

function repairTruncatedObject(start: number, cleaned: string): string {
  let body = cleaned.slice(start);
  let { objDepth, arrDepth, inString } = countOpenDepth(body);
  // If a string literal is still open (truncated mid-value), drop the dangling
  // fragment back to the last quote so we can close the enclosing object cleanly.
  if (inString) {
    const qi = body.lastIndexOf('"');
    body = qi >= 0 ? body.slice(0, qi) : body;
    const recounted = countOpenDepth(body);
    objDepth = recounted.objDepth;
    arrDepth = recounted.arrDepth;
  }
  // Trim a trailing incomplete fragment after the last structural separator.
  const trimMatch = body.match(/^[\s\S]*[,{\[]/);
  if (trimMatch) body = trimMatch[0];
  body = body.replace(/,\s*$/, '');
  if (objDepth < 0 || arrDepth < 0) throw new Error('unterminated JSON object in model output');
  // Close open arrays first (innermost-out), then objects.
  for (let i = 0; i < arrDepth; i += 1) body += ']';
  for (let i = 0; i < objDepth; i += 1) body += '}';
  return body;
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

  // Truncation recovery: the model output was cut off before the closing brace.
  // Attempt to repair rather than fail outright.
  try {
    const repaired = repairTruncatedObject(start, cleaned);
    JSON.parse(repaired); // validate it parses
    return repaired;
  } catch {
    throw new Error('unterminated JSON object in model output');
  }
}

export function safeJsonParse<T>(input: string): T {
  return JSON.parse(input) as T;
}

