import { describe, expect, it } from 'vitest';
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readCompletedIds } from './model-screen-batch';

/**
 * Batch-runner resume + record parsing tests. The model-invoke path is covered
 * by the dry-run smoke (npm run model-screen:batch -- --limit 10); here we test
 * the resume helper (skip already-completed ids) which is the correctness-critical
 * piece that must not re-run or duplicate work.
 */
describe('model-screen-batch resume', () => {
  it('returns an empty set when records.jsonl does not exist', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'batch-'));
    expect(readCompletedIds(path.join(dir, 'records.jsonl')).size).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });

  it('collects ids from existing records.jsonl', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'batch-'));
    const recordsPath = path.join(dir, 'records.jsonl');
    writeFileSync(
      recordsPath,
      [
        JSON.stringify({ version: 'model-screen.0.1', id: 'coverage.weather.001', prompt: 'p', qwenScreen: {}, glmScreen: {}, comparison: {}, templateGap: {}, trainingTarget: {} }),
        JSON.stringify({ version: 'model-screen.0.1', id: 'coverage.time_alarm.002', prompt: 'p', qwenScreen: {}, glmScreen: {}, comparison: {}, templateGap: {}, trainingTarget: {} })
      ].join('\n') + '\n',
      'utf8'
    );
    const ids = readCompletedIds(recordsPath);
    expect(ids.size).toBe(2);
    expect(ids.has('coverage.weather.001')).toBe(true);
    expect(ids.has('coverage.time_alarm.002')).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it('ignores malformed lines instead of throwing (resume must be robust)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'batch-'));
    const recordsPath = path.join(dir, 'records.jsonl');
    writeFileSync(
      recordsPath,
      [
        'not json at all',
        JSON.stringify({ version: 'model-screen.0.1', id: 'good.001', prompt: 'p', qwenScreen: {}, glmScreen: {}, comparison: {}, templateGap: {}, trainingTarget: {} }),
        '{ broken json'
      ].join('\n') + '\n',
      'utf8'
    );
    const ids = readCompletedIds(recordsPath);
    expect(ids.size).toBe(1);
    expect(ids.has('good.001')).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });
});
