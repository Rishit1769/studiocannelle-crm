# Integrations and scheduled jobs

Everything here is off until configured. Set values as Worker secrets (or `.env`
locally); never commit them. None of the providers has been exercised against its
real service yet: tests use in-process fakes.

## Google integrations (disabled)

Google Calendar, Google Tasks and Gmail integrations are intentionally hidden and disabled. The CRM uses its own calendar, tasks and notes. Scheduled calendar/task sync jobs no longer run, and `/api/integrations/google/start` and `/callback` return 404. Existing stored connections/mappings are left untouched in the database; no destructive migration is run. Do not configure `GOOGLE_*` settings for this deployment.

## Email delivery (Resend) and server-side Web Push

`RESEND_API_KEY` and `EMAIL_FROM` (a verified sender). Only members who opt in
receive notification, reminder and digest email. Remove the keys to stop.

Web Push delivers follow-ups, note tags, new call logs and the weekly 7-day lead
reminder to members with an enabled device subscription. Required settings:
`WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, and
`WEB_PUSH_SUBJECT` (normally `mailto:you@example.com`). Generate a pair with
`pnpm exec web-push generate-vapid-keys`; keep the private key in the secret
store and never commit it. Members enable a device in Settings → Notifications;
the server stores one `PushSubscription` row per device and removes expired
subscriptions (HTTP 404/410) automatically. Without all three settings the
server queues nothing for push and the settings page shows “not configured”.

## Scheduled jobs

The Worker cron (every 5 minutes, `wrangler.jsonc`) creates reminders and
digests and delivers queued email and push. Locally: `pnpm jobs:run`. External
Google calendar/task sync jobs are disabled.

## Email templates and WhatsApp

No provider or key. Templates open a `mailto:` draft; WhatsApp opens `wa.me`.
The CRM sends nothing. Ten-digit numbers are assumed to be Indian (+91). Neither
link is produced for a do-not-contact client.

## Website enquiry form

`POST /api/public/enquiry` with `Authorization: Bearer <ENQUIRY_FORM_TOKEN>` and
JSON `{ name, email | phone, brand?, website?, message? }`. Call it from the
website's server, never from browser code. Without a token of 24+ characters the
endpoint answers 404. Limit: 20 requests per hour per source IP, so one website
server is limited to 20 an hour in total. Each request creates a lead owned by
the default owner with a follow-up one day out; likely duplicates are not merged.
Revoke by rotating or removing the token. Add bot protection on the website form.

## AI call-note summaries

`ANTHROPIC_API_KEY`; optional `AI_SUMMARY_MODEL` (default `claude-opus-5-6`).
A member presses "Draft summary" on a call note: the note's text (not the client
record or contacts) is sent to Anthropic. The result is labelled a draft until a
member edits or approves it, and it changes no other data. Limit: 30 drafts per
member per hour. Check Anthropic's data retention terms before enabling. Disable
by removing the key; existing summaries remain until discarded.


