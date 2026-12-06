import { Hono } from "hono";
import { authenticate, requireRole } from "../../config/auth.middleware";
import type { AppEnv } from "../../config/env";
import { parse, parseBody } from "../../util/validate";
import { createRefundSchema, listRefundsQuerySchema, processRefundSchema } from "../dto/refund.dto";
import * as refunds from "../service/refund.service";

export const refundController = new Hono<AppEnv>();

refundController.post("/api/refunds", authenticate, requireRole("STUDENT"), async (c) => {
  const body = await parseBody(c.req.raw, createRefundSchema);
  return c.json(await refunds.requestRefund(c.env, c.get("user"), body), 201);
});

refundController.get("/api/refunds", authenticate, requireRole("STUDENT", "ADMIN"), async (c) => {
  const q = parse(listRefundsQuerySchema, c.req.query());
  return c.json(await refunds.listRefunds(c.env, c.get("user"), q), 200);
});

refundController.get("/api/bookings/:bookingId/refund", authenticate, async (c) => {
  return c.json(await refunds.getRefundByBooking(c.env, c.get("user"), c.req.param("bookingId")), 200);
});

refundController.post("/api/refunds/:id/approve", authenticate, requireRole("ADMIN"), async (c) => {
  const hasBody = (await c.req.raw.clone().text()).trim() !== "";
  const body = hasBody ? await parseBody(c.req.raw, processRefundSchema) : {};
  return c.json(await refunds.approveRefund(c.env, c.get("user"), c.req.param("id"), body), 200);
});

refundController.post("/api/refunds/:id/reject", authenticate, requireRole("ADMIN"), async (c) => {
  const hasBody = (await c.req.raw.clone().text()).trim() !== "";
  const body = hasBody ? await parseBody(c.req.raw, processRefundSchema) : {};
  return c.json(await refunds.rejectRefund(c.env, c.get("user"), c.req.param("id"), body), 200);
});
