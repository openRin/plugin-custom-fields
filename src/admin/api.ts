import { apiRequest, mutateJson } from "@openrin/admin-runtime";
import type { CustomFieldsConfig } from "../lib/types.ts";

export const customFieldsApi = {
  getConfig: () => apiRequest<CustomFieldsConfig>("/api/v1/admin/custom-fields/config"),
  saveConfig: (config: CustomFieldsConfig) =>
    mutateJson<CustomFieldsConfig>("PUT", "/api/v1/admin/custom-fields/config", config),
  getSchema: () => apiRequest<CustomFieldsConfig>("/api/v1/admin/custom-fields/schema"),
};
