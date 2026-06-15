import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readJsonlCases } from './jsonl';

const input = process.argv[2] ?? 'data/examples.jsonl';
const outDir = process.argv[3] ?? 'reports/static';
const cases = await readJsonlCases(input);

await mkdir(outDir, { recursive: true });

for (const item of cases) {
  const payload = encodeURIComponent(JSON.stringify(item));
  const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${item.id}</title>
    <meta http-equiv="refresh" content="0; url=../../dist/index.html?case=${payload}" />
  </head>
  <body>
    <a href="../../dist/index.html?case=${payload}">Open ${item.id}</a>
  </body>
</html>`;
  await writeFile(path.join(outDir, `${safeName(item.id)}.html`), html, 'utf8');
}

console.log(`wrote ${cases.length} static pages to ${outDir}`);

function safeName(value: string): string {
  return value.replace(/[^a-z0-9._-]/gi, '_');
}
