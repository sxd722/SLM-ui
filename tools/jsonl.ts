import { readFile } from 'node:fs/promises';
import type { A2UICase } from '../src/shared/a2ui-types';

export async function readJsonlCases(path: string): Promise<A2UICase[]> {
  const content = await readFile(path, 'utf8');
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line) as A2UICase;
      } catch (error) {
        throw new Error(`Invalid JSON on line ${index + 1}: ${(error as Error).message}`);
      }
    });
}

