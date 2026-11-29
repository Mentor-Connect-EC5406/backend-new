import type { Env } from "../../config/env";

export type MeetingProviderName = "GOOGLE_MEET" | "JITSI";

export type MeetingRequest = {
  bookingId: string;
  title: string;
  start: string;
  end: string;
  attendeeEmails: string[];
};

export type Meeting = { url: string; provider: MeetingProviderName };

export interface MeetingProvider {
  create(req: MeetingRequest): Promise<Meeting>;
}

type Fetch = typeof fetch;

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_EVENTS_URL = (calendarId: string) =>
  `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?conferenceDataVersion=1&sendUpdates=all`;

export const jitsiProvider: MeetingProvider = {
  create: async ({ bookingId }) => ({ url: `https://meet.jit.si/mentorconnect-${bookingId.slice(0, 8)}`, provider: "JITSI" }),
};

type GoogleConfig = { clientId: string; clientSecret: string; refreshToken: string; calendarId: string };

// a calendar event with a Meet conference on the team calendar; attendees get the invite by email
export function googleMeetProvider(config: GoogleConfig, fetchFn: Fetch = fetch): MeetingProvider {
  async function accessToken() {
    const res = await fetchFn(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: config.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!res.ok) throw new Error(`google token ${res.status}: ${await res.text()}`);
    return ((await res.json()) as { access_token: string }).access_token;
  }

  return {
    async create(req) {
      const res = await fetchFn(GOOGLE_EVENTS_URL(config.calendarId), {
        method: "POST",
        headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: req.title,
          start: { dateTime: req.start },
          end: { dateTime: req.end },
          attendees: req.attendeeEmails.map((email) => ({ email })),
          // requestId makes a retry for the same booking reuse the conference
          conferenceData: { createRequest: { requestId: req.bookingId, conferenceSolutionKey: { type: "hangoutsMeet" } } },
        }),
      });
      if (!res.ok) throw new Error(`google calendar ${res.status}: ${await res.text()}`);
      const event = (await res.json()) as {
        hangoutLink?: string;
        conferenceData?: { entryPoints?: { entryPointType: string; uri: string }[] };
      };
      const url = event.hangoutLink ?? event.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri;
      if (!url) throw new Error("google calendar returned no meet link");
      return { url, provider: "GOOGLE_MEET" };
    },
  };
}

function googleConfig(env: Env): GoogleConfig | null {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) return null;
  return {
    clientId: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    refreshToken: GOOGLE_REFRESH_TOKEN,
    calendarId: env.GOOGLE_CALENDAR_ID || "primary",
  };
}

// a confirmed booking always gets a link: Google Meet when configured, Jitsi otherwise or if Google fails
export async function createMeeting(env: Env, req: MeetingRequest, fetchFn: Fetch = fetch): Promise<Meeting> {
  const config = googleConfig(env);
  if (config) {
    try {
      return await googleMeetProvider(config, fetchFn).create(req);
    } catch (err) {
      console.error(`google meet for booking ${req.bookingId} failed, using jitsi: ${String(err)}`);
    }
  }
  return jitsiProvider.create(req);
}
