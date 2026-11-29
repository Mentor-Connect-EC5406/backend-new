import { describe, expect, it } from "vitest";
import type { Env } from "../src/config/env";
import { createMeeting, googleMeetProvider } from "../src/booking/service/meeting.service";

const req = {
  bookingId: "1b2c3d4e-0000-4000-8000-000000000000",
  title: "MentorConnect: CV review",
  start: "2026-12-01T04:30:00.000Z",
  end: "2026-12-01T05:30:00.000Z",
  attendeeEmails: ["student@test.dev", "mentor@test.dev"],
};
const google = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", GOOGLE_REFRESH_TOKEN: "refresh" } as Env;

// stands in for Google: token endpoint first, then the calendar event
function fakeGoogle(event: unknown, status = 200) {
  const calls: { url: string; body: string }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: String(init?.body ?? "") });
    if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "access" });
    return Response.json(event, { status });
  }) as typeof fetch;
  return { calls, fetchFn };
}

describe("meeting links", () => {
  it("creates a Google Meet on a calendar event that invites both people", async () => {
    const { calls, fetchFn } = fakeGoogle({ hangoutLink: "https://meet.google.com/abc-defg-hij" });
    const meeting = await googleMeetProvider({ clientId: "id", clientSecret: "s", refreshToken: "r", calendarId: "primary" }, fetchFn).create(req);
    expect(meeting).toEqual({ url: "https://meet.google.com/abc-defg-hij", provider: "GOOGLE_MEET" });
    expect(calls[1]!.url).toContain("/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all");
    const event = JSON.parse(calls[1]!.body);
    expect(event.attendees).toEqual([{ email: "student@test.dev" }, { email: "mentor@test.dev" }]);
    expect(event.conferenceData.createRequest.requestId).toBe(req.bookingId);
  });

  it("uses Jitsi when Google is not configured", async () => {
    expect(await createMeeting({} as Env, req)).toEqual({ url: "https://meet.jit.si/mentorconnect-1b2c3d4e", provider: "JITSI" });
  });

  it("falls back to Jitsi when Google fails, so a confirmed booking always has a link", async () => {
    expect((await createMeeting(google, req, fakeGoogle({ error: "nope" }, 403).fetchFn)).provider).toBe("JITSI");
    expect((await createMeeting(google, req, fakeGoogle({}).fetchFn)).provider).toBe("JITSI");
  });
});
