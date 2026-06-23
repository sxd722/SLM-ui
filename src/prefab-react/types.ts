import type { ComponentType } from 'react';
import type { OrchestrationItem, PrefabSize, ToolCallResult, ToolName } from '../prefab/prefab-engine';

export interface PrefabActionRequest {
  actionId: string;
  toolName: ToolName;
  slots: Record<string, string>;
  toolArgs: Record<string, string>;
}

export interface ReactPrefabProps {
  instanceKey: string;
  prefabId: string;
  size: PrefabSize;
  intentId: string;
  confidence: number;
  slots: Record<string, string>;
  missingData: string[];
  toolBinding: OrchestrationItem;
  toolResult?: ToolCallResult;
  busy: boolean;
  onAction(request: PrefabActionRequest): Promise<void>;
  // Capability-aware content plan + dataset. Absent for prefabs without a
  // contentContract; components must degrade gracefully (current static behavior)
  // when these are undefined.
  contentPlan?: PrefabContentPlan;
  contentData?: ContentDataset;
}

export interface ContentPlanSubject {
  id: string;
  label: string;
  providerId: string;
}

export interface ContentPlanSelectedField {
  fieldId: string;
  displayLabel: string;
  role: 'identity' | 'primary' | 'secondary' | 'constraint' | 'status';
  reasonCode: string;
}

export interface PrefabContentPlan {
  version: 'prefab-content.0.1';
  prefabId: string;
  taskId: string;
  subjects: ContentPlanSubject[];
  selectedFields: ContentPlanSelectedField[];
  dataRequests: Array<{ providerId: string; subjectIds: string[]; fieldIds: string[] }>;
  confidence: number;
  planner: 'local-rules' | 'glm-fallback';
  missing: string[];
}

export interface ContentDatasetRow {
  subjectId: string;
  values: Record<string, number | string | null>;
}

export interface ContentDataset {
  providerId: string;
  simulation: true;
  sourceTimestamp: string;
  rows: ContentDatasetRow[];
}

export type ReactPrefabComponent = ComponentType<ReactPrefabProps>;

export interface ReactPrefabDescriptor extends ReactPrefabProps {
  hostId: string;
}

