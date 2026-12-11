import { Hono } from "hono";
import { z } from "zod";
import { authenticate, requireRole } from "../../config/auth.middleware";
import type { AppEnv } from "../../config/env";
import { pageQuerySchema } from "../../util/pagination";
import { parse, parseBody } from "../../util/validate";
import {
  adminListBookingsQuerySchema,
  cancelBookingSchema,
  completeSessionSchema,
  createBookingSchema,
  createReviewSchema,
  listBookingsQuerySchema,
  listReviewsQuerySchema,
  rescheduleBookingSchema,
} from "../dto/booking.dto";
import {
  approveRescheduleRequestSchema,
  createRescheduleRequestSchema,
  listRescheduleRequestsQuerySchema,
  rejectRescheduleRequestSchema,
} from "../dto/reschedule-request.dto";
import * as bookings from "../service/booking.service";
import * as rescheduleRequests from "../service/reschedule-request.service";
import * as reviews from "../service/review.service";
import * as sessions from "../service/session.service";

export const bookingController = new Hono<AppEnv>();

bookingController.post("/api/bookings", authenticate, requireRole("STUDENT"), async (c) => {
  const body = await parseBody(c.req.raw, createBookingSchema);
  return c.json(await bookings.createBooking(c.env, c.get("user"), body), 201);
});

bookingController.get("/api/bookings", authenticate, requireRole("STUDENT", "MENTOR"), async (c) => {
  const q = parse(listBookingsQuerySchema, c.req.query());
  return c.json(await bookings.listBookings(c.env, c.get("user"), q), 200);
});

bookingController.get("/api/admin/bookings", authenticate, requireRole("ADMIN"), async (c) => {
  const q = parse(adminListBookingsQuerySchema, c.req.query());
  return c.json(await bookings.listAdminBookings(c.env, q), 200);
});

bookingController.get("/api/bookings/:id", authenticate, async (c) => {
  return c.json(await bookings.getBooking(c.env, c.get("user"), c.req.param("id")), 200);
});

bookingController.post("/api/bookings/:id/accept", authenticate, async (c) => {
  return c.json(await bookings.acceptBooking(c.env, c.get("user"), c.req.param("id")), 200);
});

bookingController.post("/api/bookings/:id/decline", authenticate, async (c) => {
  // the body is optional
  const hasBody = (await c.req.raw.clone().text()).trim() !== "";
  const body = hasBody ? await parseBody(c.req.raw, cancelBookingSchema) : {};
  return c.json(await bookings.declineBooking(c.env, c.get("user"), c.req.param("id"), body), 200);
});

bookingController.post("/api/bookings/:id/reschedule", authenticate, async (c) => {
  const body = await parseBody(c.req.raw, rescheduleBookingSchema);
  return c.json(await bookings.rescheduleBooking(c.env, c.get("user"), c.req.param("id"), body), 201);
});

// a student asks for another time, the mentor picks one or declines
bookingController.post("/api/bookings/:id/reschedule-requests", authenticate, requireRole("STUDENT"), async (c) => {
  const hasBody = (await c.req.raw.clone().text()).trim() !== "";
  const body = hasBody ? await parseBody(c.req.raw, createRescheduleRequestSchema) : {};
  return c.json(await rescheduleRequests.createRequest(c.env, c.get("user"), c.req.param("id"), body), 201);
});

bookingController.get("/api/reschedule-requests", authenticate, requireRole("STUDENT", "MENTOR"), async (c) => {
  const q = parse(listRescheduleRequestsQuerySchema.extend({ bookingId: z.string().uuid().optional() }), c.req.query());
  return c.json(await rescheduleRequests.listRequests(c.env, c.get("user"), q), 200);
});

bookingController.post("/api/reschedule-requests/:id/approve", authenticate, requireRole("MENTOR"), async (c) => {
  const body = await parseBody(c.req.raw, approveRescheduleRequestSchema);
  return c.json(await rescheduleRequests.approveRequest(c.env, c.get("user"), c.req.param("id"), body), 201);
});

bookingController.post("/api/reschedule-requests/:id/reject", authenticate, requireRole("MENTOR"), async (c) => {
  const hasBody = (await c.req.raw.clone().text()).trim() !== "";
  const body = hasBody ? await parseBody(c.req.raw, rejectRescheduleRequestSchema) : {};
  return c.json(await rescheduleRequests.rejectRequest(c.env, c.get("user"), c.req.param("id"), body), 200);
});

bookingController.post("/api/bookings/:id/cancel", authenticate, async (c) => {
  // the body is optional
  const hasBody = (await c.req.raw.clone().text()).trim() !== "";
  const body = hasBody ? await parseBody(c.req.raw, cancelBookingSchema) : {};
  return c.json(await bookings.cancelBooking(c.env, c.get("user"), c.req.param("id"), body), 200);
});

bookingController.get("/api/bookings/:id/session", authenticate, async (c) => {
  return c.json(await sessions.getSession(c.env, c.get("user"), c.req.param("id")), 200);
});

bookingController.post("/api/bookings/:id/session/start", authenticate, async (c) => {
  return c.json(await sessions.startSession(c.env, c.get("user"), c.req.param("id")), 200);
});

bookingController.post("/api/bookings/:id/session/complete", authenticate, async (c) => {
  const body = await parseBody(c.req.raw, completeSessionSchema);
  return c.json(await sessions.completeSession(c.env, c.get("user"), c.req.param("id"), body), 200);
});

bookingController.post("/api/bookings/:id/review", authenticate, async (c) => {
  const body = await parseBody(c.req.raw, createReviewSchema);
  return c.json(await reviews.createReview(c.env, c.get("user"), c.req.param("id"), body), 201);
});

bookingController.get("/api/mentors/:id/reviews", async (c) => {
  const q = parse(pageQuerySchema, c.req.query());
  return c.json(await reviews.listMentorReviews(c.env, c.req.param("id"), q), 200);
});

bookingController.get("/api/reviews", authenticate, async (c) => {
  const q = parse(listReviewsQuerySchema, c.req.query());
  return c.json(await reviews.listReviews(c.env, q), 200);
});
