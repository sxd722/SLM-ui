import { describe, expect, it } from 'vitest';
import { registry } from '../prefab/prefab-engine';
import { knownCapabilityFieldIds } from './types';

/**
 * Generality proof: weather, sports countdown and DND all declare a
 * contentContract whose default field roles are valid capability field ids, so
 * the same Content Planner protocol drives all three task families — not just
 * product comparison.
 */
describe('contentContract generality', () => {
  const find = (prefabId: string) => registry.find((entry) => entry.prefabId === prefabId);

  it('weather.action_advice declares precipitation/wind/feels_like', () => {
    const def = find('weather.action_advice');
    expect(def).toBeDefined();
    const roles = def!.contentContract!.defaultFieldRoles;
    expect(roles).toEqual(['precipitation', 'wind', 'feels_like']);
    for (const id of roles) expect(knownCapabilityFieldIds).toContain(id);
  });

  it('sports.watch_countdown declares event/target_time/participants/reminder_status', () => {
    const def = find('sports.watch_countdown');
    expect(def).toBeDefined();
    const roles = def!.contentContract!.defaultFieldRoles;
    expect(roles).toEqual(['event', 'target_time', 'participants', 'reminder_status']);
    for (const id of roles) expect(knownCapabilityFieldIds).toContain(id);
  });

  it('focus.dnd_session declares duration/allowed_callers/confirmation_status', () => {
    const def = find('focus.dnd_session');
    expect(def).toBeDefined();
    const roles = def!.contentContract!.defaultFieldRoles;
    expect(roles).toEqual(['duration', 'allowed_callers', 'confirmation_status']);
    for (const id of roles) expect(knownCapabilityFieldIds).toContain(id);
  });

  it('every declared contentContract role is a known capability field id', () => {
    const contracted = registry.filter((entry) => entry.contentContract);
    expect(contracted.length).toBeGreaterThanOrEqual(5);
    for (const entry of contracted) {
      for (const id of entry.contentContract!.defaultFieldRoles) {
        expect(knownCapabilityFieldIds).toContain(id);
      }
    }
  });
});
