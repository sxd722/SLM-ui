import { readJsonlCases } from './jsonl';
import { validateA2UI } from '../src/shared/a2ui-validation';

const input = process.argv[2] ?? 'data/examples.jsonl';
const cases = await readJsonlCases(input);
let failed = 0;

for (const item of cases) {
  const result = validateA2UI(item.a2ui);
  if (!item.id || !item.intent) {
    failed += 1;
    console.error(`${item.id ?? '<missing id>'}: missing id or intent`);
  }
  if (!result.valid) {
    failed += 1;
    console.error(`${item.id}: ${result.errors.join('; ')}`);
  }
}

console.log(`validated ${cases.length} cases, failed ${failed}`);
if (failed > 0) {
  process.exitCode = 1;
}

