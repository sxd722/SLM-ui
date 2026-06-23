import type { ReactPrefabComponent } from './types';
import { AlarmSetCard } from './prefabs/AlarmSetCard';
import { DndSessionCard } from './prefabs/DndSessionCard';
import { MediaHeadphoneCard } from './prefabs/MediaHeadphoneCard';
import { ReplyDraftCard } from './prefabs/ReplyDraftCard';
import { RideHailingCard } from './prefabs/RideHailingCard';
import { ShoppingDecisionCard } from './prefabs/ShoppingDecisionCard';
import { SportsCountdownCard } from './prefabs/SportsCountdownCard';
import { WeatherActionCard } from './prefabs/WeatherActionCard';
import { ProductComparisonCard } from './prefabs/ProductComparisonCard';

const registry = new Map<string, ReactPrefabComponent>([
  ['focus.dnd_session', DndSessionCard],
  ['weather.action_advice', WeatherActionCard],
  ['sports.watch_countdown', SportsCountdownCard],
  ['media.headphone_music', MediaHeadphoneCard],
  ['mobility.ride_hailing', RideHailingCard],
  ['communication.reply_draft', ReplyDraftCard],
  ['shopping.price_decision', ShoppingDecisionCard],
  ['time.alarm_set', AlarmSetCard],
  ['product.comparison_matrix', ProductComparisonCard]
]);

export const reactPrefabIds = new Set(registry.keys());

export function getReactPrefabComponent(prefabId: string): ReactPrefabComponent | undefined {
  return registry.get(prefabId);
}
