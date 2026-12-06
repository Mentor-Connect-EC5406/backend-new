import { Hono } from "hono";
import { authenticate, requireRole } from "../../config/auth.middleware";
import type { AppEnv } from "../../config/env";
import { parse } from "../../util/validate";
import { analyticsQuerySchema, listActivityQuerySchema } from "../dto/admin.dto";
import * as service from "../service/admin.service";

export const adminController = new Hono<AppEnv>();

adminController.get("/api/admin/analytics", authenticate, requireRole("ADMIN"), async (c) => {
  const q = parse(analyticsQuerySchema, c.req.query());
  return c.json(await service.getAnalytics(c.env.DB, q));
});

adminController.get("/api/admin/activity", authenticate, requireRole("ADMIN"), async (c) => {
  const q = parse(listActivityQuerySchema, c.req.query());
  return c.json(await service.listActivity(c.env.DB, q));
});
