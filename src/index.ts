import { Hono } from "hono";
import { cors } from "hono/cors";
import type { AppEnv, Env } from "./config/env";
import { userController } from "./user/controller/user.controller";
import { mentorController } from "./mentor/controller/mentor.controller";
import { bookingController } from "./booking/controller/booking.controller";
import { notificationController } from "./notification/controller/notification.controller";
import { fileController } from "./file/controller/file.controller";
import { goalController } from "./mentorship/controller/goal.controller";
import { programController } from "./mentorship/controller/program.controller";
import { expirePendingPrograms } from "./mentorship/service/program.service";
import { reportController } from "./analytic/controller/report.controller";
import { adminController } from "./analytic/controller/admin.controller";
import { paymentController } from "./payment/controller/payment.controller";
import { refundController } from "./payment/controller/refund.controller";
import { expirePendingBookings } from "./booking/service/booking-expiry.service";
import { sendCompletionReminders, sendSessionReminders } from "./booking/service/session-reminder.service";
import { queueSessionReminders } from "./notification/service/booking-email.service";
import { sendPendingEmails } from "./notification/service/email.service";
import { errorHandler, notFoundHandler } from "./exception/error-handler";
import { nowIso } from "./util/time";

const app = new Hono<AppEnv>();

app.use("*", (c, next) => {
  const allowed = (c.env.ALLOWED_ORIGINS ?? "http://localhost:5173")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return cors({
    origin: (origin) => (allowed.includes(origin) ? origin : null),
    allowHeaders: ["Authorization", "Content-Type"],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    maxAge: 86400,
  })(c, next);
});

app.get("/api/health", (c) => c.json({ status: "UP", time: nowIso() }));

app.route("/", userController);
app.route("/", mentorController);
app.route("/", bookingController);
app.route("/", notificationController);
app.route("/", fileController);
app.route("/", goalController);
app.route("/", programController);
app.route("/", reportController);
app.route("/", adminController);
app.route("/", paymentController);
app.route("/", refundController);

app.onError(errorHandler);
app.notFound(notFoundHandler);

export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(expirePendingBookings(env));
    ctx.waitUntil(expirePendingPrograms(env.DB));
    ctx.waitUntil(queueSessionReminders(env.DB));
    ctx.waitUntil(sendSessionReminders(env.DB));
    ctx.waitUntil(sendCompletionReminders(env.DB));
    ctx.waitUntil(sendPendingEmails(env));
  },
} satisfies ExportedHandler<Env>;
