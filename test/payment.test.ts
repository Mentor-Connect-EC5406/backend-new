import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { computePayhereNotifySig } from "../src/payment/service/payment.service";
import { admin, api, approvedMentor, registered } from "./helpers";

// the merchant values vitest.config.ts gives the worker
const MERCHANT_ID = "1200000";
const MERCHANT_SECRET = "test-payhere-secret";

function notify(orderId: string, amount: string, statusCode: string) {
  const form = new URLSearchParams({
    merchant_id: MERCHANT_ID,
    order_id: orderId,
    // PayHere ids are unique per payment
    payment_id: `${orderId}-${statusCode}`,
    payhere_amount: amount,
    payhere_currency: "LKR",
    status_code: statusCode,
    md5sig: computePayhereNotifySig(MERCHANT_ID, orderId, amount, "LKR", statusCode, MERCHANT_SECRET),
  });
  return SELF.fetch("https://api.test/api/payments/payhere/notify", { method: "POST", body: form });
}

type Note = { type: string; title: string };
const notes = async (token: string) => (await api("GET", "/api/notifications", { token })).body.content as Note[];

async function checkout() {
  const setup = await approvedMentor(6000);
  const student = await registered("STUDENT");
  const res = await api("POST", "/api/payments/payhere/checkout", { token: student.token, body: { slotId: setup.slotId, topic: "CV review" } });
  expect(res.status).toBe(201);
  return { ...setup, student, checkout: res.body };
}

describe("paid booking", () => {
  it("waits for payment without asking the mentor to answer", async () => {
    const { mentor, student, checkout: c } = await checkout();
    const booking = await api("GET", `/api/bookings/${c.bookingId}`, { token: student.token });
    expect(booking.body).toMatchObject({ status: "PENDING", meetingUrl: null });
    expect((await notes(mentor.token)).some((n) => n.type === "BOOKING_CREATED")).toBe(false);
  });

  it("is confirmed once PayHere reports it paid; then both get the mentor's link", async () => {
    const { mentor, student, checkout: c } = await checkout();
    const url = "https://zoom.us/j/123456789";
    await api("PUT", "/api/mentors/me/meeting-link", { token: mentor.token, body: { meetingUrl: url } });
    expect((await api("GET", `/api/bookings/${c.bookingId}`, { token: mentor.token })).body.meetingUrl).toBeNull();
    expect((await notify(c.fields.order_id, c.fields.amount, "2")).status).toBe(200);

    const forStudent = await api("GET", `/api/bookings/${c.bookingId}`, { token: student.token });
    const forMentor = await api("GET", `/api/bookings/${c.bookingId}`, { token: mentor.token });
    expect(forStudent.body.status).toBe("CONFIRMED");
    expect(forStudent.body.meetingUrl).toBe(url);
    expect(forMentor.body.meetingUrl).toBe(url);
    expect((await api("GET", `/api/bookings/${c.bookingId}/payment`, { token: student.token })).body.status).toBe("PAID");
    expect((await notes(mentor.token)).map((n) => n.title)).toContain("Paid session confirmed");

    // a repeated notification changes nothing
    expect((await notify(c.fields.order_id, c.fields.amount, "2")).status).toBe(200);
    expect((await api("GET", `/api/bookings/${c.bookingId}`, { token: mentor.token })).body.meetingUrl).toBe(url);
  });

  it("stays pending when the payment fails or the signature is wrong", async () => {
    const { student, checkout: c } = await checkout();
    const forged = new URLSearchParams({ merchant_id: MERCHANT_ID, order_id: c.fields.order_id, payhere_amount: c.fields.amount, payhere_currency: "LKR", status_code: "2", md5sig: "X" });
    expect((await SELF.fetch("https://api.test/api/payments/payhere/notify", { method: "POST", body: forged })).status).toBe(403);
    expect((await notify(c.fields.order_id, c.fields.amount, "-2")).status).toBe(200);
    expect((await api("GET", `/api/bookings/${c.bookingId}`, { token: student.token })).body.status).toBe("PENDING");
  });

  it("cancels the booking and frees the slot when an admin approves a refund", async () => {
    const { mentorId, slotId, student, checkout: c } = await checkout();
    expect((await notify(c.fields.order_id, c.fields.amount, "2")).status).toBe(200);

    const refund = await api("POST", "/api/refunds", { token: student.token, body: { bookingId: c.bookingId, reason: "Cannot attend" } });
    expect(refund.status).toBe(201);

    const adm = await admin();
    const approved = await api("POST", `/api/refunds/${refund.body.id}/approve`, { token: adm.token, body: {} });
    expect(approved.status).toBe(200);

    const booking = await api("GET", `/api/bookings/${c.bookingId}`, { token: student.token });
    expect(booking.body.status).toBe("CANCELLED");

    const slots = await api("GET", `/api/mentors/${mentorId}/slots`);
    expect(slots.status).toBe(200);
    expect((slots.body as { id: string; status: string }[]).some((s) => s.id === slotId && s.status === "AVAILABLE")).toBe(true);
  });
});
