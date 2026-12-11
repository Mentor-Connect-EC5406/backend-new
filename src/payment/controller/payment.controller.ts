import { Hono } from "hono";
import { authenticate, requireRole } from "../../config/auth.middleware";
import type { AppEnv } from "../../config/env";
import { parse, parseBody } from "../../util/validate";
import { adminListPaymentsQuerySchema, createPayhereCheckoutSchema } from "../dto/payment.dto";
import * as payments from "../service/payment.service";

export const paymentController = new Hono<AppEnv>();

paymentController.post("/api/payments/payhere/checkout", authenticate, requireRole("STUDENT"), async (c) => {
  const body = await parseBody(c.req.raw, createPayhereCheckoutSchema);
  const origin = new URL(c.req.url).origin;
  return c.json(await payments.createPayhereCheckout(c.env, c.get("user"), body, origin), 201);
});

// Public server-to-server webhook called by PayHere
paymentController.post("/api/payments/payhere/notify", async (c) => {
  const formData = await c.req.parseBody();
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(formData)) {
    if (typeof value === "string") record[key] = value;
  }
  await payments.handlePayhereNotify(c.env, record);
  return c.text("OK", 200);
});

paymentController.get("/api/bookings/:bookingId/payment", authenticate, async (c) => {
  return c.json(await payments.getPaymentByBooking(c.env, c.get("user"), c.req.param("bookingId")), 200);
});

paymentController.get("/api/admin/payments", authenticate, requireRole("ADMIN"), async (c) => {
  const q = parse(adminListPaymentsQuerySchema, c.req.query());
  return c.json(await payments.listAdminPayments(c.env, q), 200);
});

paymentController.get("/api/payments/:id", authenticate, async (c) => {
  return c.json(await payments.getPayment(c.env, c.get("user"), c.req.param("id")), 200);
});
