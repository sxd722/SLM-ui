/**
 * Browser-safe render metadata for the H5 prefab renderer.
 *
 * IMPORTANT: This module must NOT import `prefab-engine.ts` or any Node-only
 * dependency (node:fs, node:path, node-llama-cpp, inference runtime, ...).
 * Doing so pulls the server-side module graph into the Vite browser bundle and
 * breaks `npm run build`. The registry is loaded as static JSON via Vite's
 * native JSON import, which is bundler-safe.
 *
 * Source of truth: data/prefabs/registry-base.json + registry-additions.json.
 * Keep the PrefabEntry shape in sync with PrefabDefinition in prefab-engine.ts.
 */

import baseRegistry from '../../data/prefabs/registry-base.json';
import additionsRegistry from '../../data/prefabs/registry-additions.json';

export type RiskLevel = 'low' | 'medium' | 'high';

export interface RenderConfig {
  tone: string;
  fields: string[];
  fieldLabels?: Record<string, string>;
  note?: string;
  actions?: string[];
  list?: string[];
}

interface PrefabEntry {
  intentId: string;
  prefabId: string;
  title: string;
  description: string;
  bundleId: string;
  requiredSlots: string[];
  optionalSlots: string[];
  riskLevel: RiskLevel;
  tags?: {
    domainTags?: string[];
    taskTags?: string[];
    uiIntentTags?: string[];
    dataNeeds?: string[];
  };
  renderConfig?: RenderConfig;
}

interface RegistryFile {
  prefabs: PrefabEntry[];
}

const entries: PrefabEntry[] = [
  ...((baseRegistry as RegistryFile).prefabs ?? []),
  ...((additionsRegistry as RegistryFile).prefabs ?? [])
];

const byPrefabId = new Map<string, PrefabEntry>();
for (const entry of entries) {
  if (!byPrefabId.has(entry.prefabId)) byPrefabId.set(entry.prefabId, entry);
}

/**
 * Default tool bound to a prefab. Mirrors allowedToolsForPrefab()[0] in the
 * engine so the renderer can label a tool without a Node import. If a prefab is
 * not listed, generic prefabs fall back to generic.prepareCard.
 */
const DEFAULT_TOOL: Record<string, string> = {
  'weather.action_advice': 'weather.getForecast',
  'care.proactive_message': 'message.composeGreeting',
  'focus.dnd_session': 'focus.prepareDndSession',
  'sports.watch_countdown': 'time.resolveCountdownTarget',
  'time.countdown_card': 'time.resolveCountdownTarget',
  'event.countdown_card': 'time.resolveCountdownTarget',
  'shopping.price_decision': 'shopping.prepareDecision',
  'finance.bill_reminder': 'finance.prepareBillReminder',
  'home.iot_control': 'iot.prepareDeviceCommand',
  'mobility.ride_hailing': 'mobility.prepareRideRequest',
  'device.system_governance': 'device.prepareSystemAction',
  'sports.live_companion': 'sports.getLiveContext',
  'media.headphone_music': 'media.preparePlayback',
  'health.sleep_nudge': 'health.prepareSleepNudge',
  'communication.reply_draft': 'communication.prepareReplyDraft',
  'security.privacy_alert': 'security.prepareSafetyChecklist',
  'checklist.preparation': 'checklist.prepareItems',
  'time.alarm_set': 'time.prepareAlarm',
  'time.timer_quick': 'time.startTimer',
  'time.world_clock': 'time.lookupWorldClock',
  'health.medication_reminder': 'health.prepareMedicationReminder',
  'health.water_log': 'health.logWaterIntake',
  'health.workout_log': 'health.logWorkout',
  'comm.quick_reply_template': 'communication.prepareQuickReply',
  'comm.share_card': 'communication.prepareShareCard',
  'util.aa_split': 'util.calculateAaSplit',
  'util.unit_convert': 'util.convertUnit',
  'util.qr_action': 'util.prepareQrAction'
};

export function renderConfigForPrefab(prefabId: string): RenderConfig | undefined {
  return byPrefabId.get(prefabId)?.renderConfig;
}

export function titleForPrefab(prefabId: string): string | undefined {
  return byPrefabId.get(prefabId)?.title;
}

export function defaultToolForPrefab(prefabId: string): string {
  if (prefabId.startsWith('generic.')) return 'generic.prepareCard';
  return DEFAULT_TOOL[prefabId] ?? 'generic.prepareCard';
}

export function registryMetadata(): { count: number; prefabIds: string[] } {
  return { count: byPrefabId.size, prefabIds: [...byPrefabId.keys()] };
}
