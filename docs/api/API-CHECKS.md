# API checks

Built: the route exists in the Worker. Tested: passed in Postman.

Collections in `docs/api/postman/edge-api/`:
Login is Asgardeo only; every collection uses Asgardeo access tokens (see README, Testing with Postman).

- `mentorconnect-edge-api.postman_collection.json`: register, user and mentor endpoints
- `mentorconnect-edge-api-flow.postman_collection.json`: end-to-end flow covering register, mentor, booking, notification and conversation endpoints
- `mentorconnect-edge-api-frontend.postman_collection.json`: frontend handoff features: LKR, slot rules, public mentor pages, search filters, extended profiles, saved mentors, goals, reports, admin stats
- `mentorconnect-edge-api-asgardeo.postman_collection.json`: real Asgardeo login (OAuth 2.0 PKCE, run by hand), covers `POST /api/users/register`

Known gaps:
- Reviews (`POST /api/bookings/{id}/review`, `GET /api/reviews`) are not tested, because a review needs a COMPLETED booking and the session can only start 15 minutes before the slot, so the flow cannot reach it.
- `POST /api/bookings/{id}/session/start` is called only for the 409 "too early" case, so the success case is not tested. `session/complete` depends on it.
- `GET /api/health` is not called by any collection.

| Service | Method | Path | Built | Tested |
|---|---|---|---|---|
| health | GET | /api/health | ✅ | ⬜ |
| user | POST | /api/users/register | ✅ | ✅ |
| user | GET | /api/users/me | ✅ | ✅ |
| user | PUT | /api/users/me | ✅ | ✅ |
| user | GET | /api/users | ✅ | ✅ |
| user | PUT | /api/users/{id}/status | ✅ | ✅ |
| user | POST | /api/users/me/avatar-upload-url | ✅ | ⬜ |
| user | GET | /api/students/me/profile | ✅ | ✅ |
| user | PUT | /api/students/me/profile | ✅ | ✅ |
| mentor | GET | /api/mentors/me | ✅ | ✅ |
| mentor | PUT | /api/mentors/me | ✅ | ✅ |
| mentor | GET | /api/mentors/me/meeting-link | ✅ | ⬜ |
| mentor | PUT | /api/mentors/me/meeting-link | ✅ | ⬜ |
| mentor | GET | /api/mentors | ✅ | ✅ |
| mentor | GET | /api/mentors/{id} | ✅ | ✅ |
| mentor | GET | /api/expertise-categories | ✅ | ✅ |
| mentor | POST | /api/expertise-categories | ✅ | ✅ |
| mentor | POST | /api/expertise-categories/{id}/expertises | ✅ | ✅ |
| mentor | PUT | /api/mentors/me/expertises | ✅ | ✅ |
| mentor | POST | /api/mentors/me/slots | ✅ | ✅ |
| mentor | GET | /api/mentors/me/slots | ✅ | ✅ |
| mentor | PUT | /api/mentors/me/slots/{slotId} | ✅ | ✅ |
| mentor | DELETE | /api/mentors/me/slots/{slotId} | ✅ | ✅ |
| mentor | GET | /api/mentors/{id}/slots | ✅ | ✅ |
| mentor | POST | /api/mentors/me/verifications | ✅ | ✅ |
| mentor | GET | /api/mentors/me/verifications | ✅ | ✅ |
| mentor | GET | /api/verifications | ✅ | ✅ |
| mentor | PUT | /api/verifications/{id} | ✅ | ✅ |
| mentor | POST | /api/mentors/me/verification-upload-url | ✅ | ✅ |
| booking | POST | /api/bookings | ✅ | ✅ |
| booking | GET | /api/bookings | ✅ | ✅ |
| booking | GET | /api/bookings/{id} | ✅ | ✅ |
| booking | POST | /api/bookings/{id}/accept | ✅ | ⬜ |
| booking | POST | /api/bookings/{id}/decline | ✅ | ⬜ |
| booking | POST | /api/bookings/{id}/reschedule | ✅ | ⬜ |
| booking | POST | /api/bookings/{id}/cancel | ✅ | ⬜ |
| booking | GET | /api/bookings/{id}/session | ✅ | ✅ |
| booking | POST | /api/bookings/{id}/session/start | ✅ | ⬜ |
| booking | POST | /api/bookings/{id}/session/complete | ✅ | ⬜ |
| booking | POST | /api/bookings/{id}/review | ✅ | ⬜ |
| booking | GET | /api/mentors/{id}/reviews | ✅ | ✅ |
| booking | GET | /api/reviews | ✅ | ⬜ |
| notification | GET | /api/notifications | ✅ | ✅ |
| notification | PUT | /api/notifications/read-all | ✅ | ✅ |
| notification | PUT | /api/notifications/{id}/read | ✅ | ✅ |
| notification | POST | /api/conversations | ✅ | ✅ |
| notification | GET | /api/conversations | ✅ | ✅ |
| notification | GET | /api/conversations/{id}/messages | ✅ | ✅ |
| notification | POST | /api/conversations/{id}/messages | ✅ | ✅ |
| notification | PUT | /api/conversations/{id}/read | ✅ | ✅ |
| notification | POST | /api/conversations/{id}/attachment-upload-url | ✅ | ⬜ |
| notification | GET | /api/admin/conversations | ✅ | ⬜ |
| notification | GET | /api/admin/conversations/{id}/messages | ✅ | ⬜ |
| file | GET | /api/files/{key} | ✅ | ⬜ |
| mentor | GET | /api/students/me/saved-mentors | ✅ | ✅ |
| mentor | PUT | /api/students/me/saved-mentors/{id} | ✅ | ✅ |
| mentor | DELETE | /api/students/me/saved-mentors/{id} | ✅ | ✅ |
| mentorship | GET | /api/goals | ✅ | ✅ |
| mentorship | POST | /api/goals | ✅ | ✅ |
| mentorship | PATCH | /api/goals/{id} | ✅ | ✅ |
| mentorship | DELETE | /api/goals/{id} | ✅ | ✅ |
| mentorship | POST | /api/programs | ✅ |  |
| mentorship | GET | /api/programs | ✅ |  |
| mentorship | GET | /api/programs/{id} | ✅ |  |
| mentorship | POST | /api/programs/{id}/accept | ✅ |  |
| mentorship | POST | /api/programs/{id}/decline | ✅ |  |
| mentorship | PUT | /api/programs/{id}/status | ✅ |  |
| mentorship | POST | /api/programs/{id}/goals | ✅ |  |
| mentorship | GET | /api/programs/{id}/goals | ✅ |  |
| mentorship | PUT | /api/program-goals/{id} | ✅ |  |
| mentorship | POST | /api/program-goals/{id}/tasks | ✅ |  |
| mentorship | GET | /api/programs/{id}/tasks | ✅ |  |
| mentorship | PUT | /api/tasks/{id} | ✅ |  |
| mentorship | PUT | /api/tasks/{id}/status | ✅ |  |
| mentorship | POST | /api/program-goals/{id}/progress | ✅ |  |
| mentorship | GET | /api/program-goals/{id}/progress | ✅ |  |
| mentorship | POST | /api/programs/{id}/notes | ✅ |  |
| mentorship | GET | /api/programs/{id}/notes | ✅ |  |
| analytic | POST | /api/reports | ✅ | ✅ |
| analytic | GET | /api/reports/mine | ✅ | ✅ |
| analytic | GET | /api/reports | ✅ | ✅ |
| analytic | GET | /api/reports/{id} | ✅ | ✅ |
| analytic | PUT | /api/reports/{id} | ✅ | ✅ |
| analytic | GET | /api/admin/stats | ✅ | ✅ |
| analytic | GET | /api/admin/analytics | ✅ |  |
| analytic | GET | /api/admin/activity | ✅ |  |
| user | GET | /api/admin/users/{id} | ✅ |  |
| booking | GET | /api/admin/bookings | ✅ |  |
| payment | GET | /api/admin/payments | ✅ |  |
