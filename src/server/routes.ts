import { Router } from "@openrin/contracts/router";
import { hasPermission } from "@openrin/core";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { AppError, validateJson } from "@openrin/server/errors";
import { type CustomFieldsConfig, CustomFieldsConfigSchema } from "../lib/types.ts";
import { registerCustomFieldsServerErrors } from "./errors.ts";
import { readCustomFieldsConfig, writeCustomFieldsConfig } from "./storage.ts";

export function createCustomFieldsRoutes() {
  registerCustomFieldsServerErrors();
  const app = new Router<ServerEnv>();

  app.get("/schema", async (c) => {
    const user = c.get("user");
    if (!user) {
      throw AppError.raw("UNAUTHORIZED", 401, "Authentication required");
    }
    if (
      !hasPermission(user.role, "entries:manage:own") &&
      !hasPermission(user.role, "entries:manage:any") &&
      !hasPermission(user.role, "site:manage")
    ) {
      throw new AppError("FORBIDDEN", 403, "customFields.forbiddenSchema");
    }
    const config = await readCustomFieldsConfig(c.get("rawDb"));
    return c.json(config);
  });

  app.get("/config", requirePermission("site:manage"), async (c) => {
    const config = await readCustomFieldsConfig(c.get("rawDb"));
    return c.json(config);
  });

  app.put(
    "/config",
    requirePermission("site:manage"),
    validateJson(CustomFieldsConfigSchema, "customFields.invalidConfig"),
    async (c) => {
      const input = c.req.valid<CustomFieldsConfig>("json");
      const saved = await writeCustomFieldsConfig(c.get("rawDb"), input);
      return c.json(saved);
    },
  );

  return app;
}
