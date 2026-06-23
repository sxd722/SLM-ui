import type { AppFunctionProvider, CapabilityField, ContentDataRequest, ContentDataset, EntityResolution } from './types';
import { contentDataRequestSchema, contentDatasetSchema } from './types';

export interface AppFunctionRegistry {
  resolveEntities(mentions: string[]): Promise<EntityResolution[]>;
  getCapabilities(entityType: string, taskId: string): Promise<CapabilityField[]>;
  fetchData(request: ContentDataRequest): Promise<ContentDataset>;
}

export function createAppFunctionRegistry(providers: AppFunctionProvider[]): AppFunctionRegistry {
  const providerMap = new Map(providers.map((provider) => [provider.providerId, provider]));

  return {
    async resolveEntities(mentions) {
      const resolutions = await Promise.all(providers.map((provider) => provider.resolveEntities(mentions)));
      return resolutions.flat();
    },
    async getCapabilities(entityType, taskId) {
      const provider = providers.find((item) => item.supports(entityType, taskId));
      if (!provider) {
        return [];
      }
      return provider.getCapabilities(entityType, taskId);
    },
    async fetchData(request) {
      const validatedRequest = contentDataRequestSchema.parse(request);
      const provider = providerMap.get(validatedRequest.providerId);
      if (!provider) {
        throw new Error(`Unknown provider: ${validatedRequest.providerId}`);
      }
      const dataset = await provider.fetchData(validatedRequest);
      return contentDatasetSchema.parse(dataset);
    }
  };
}
