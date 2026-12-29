# Integrations and scheduled jobs

Everything here is off until configured. Set values as Worker secrets (or `.env`
locally); never commit them. None of the providers has been exercised against its
real service yet: tests use in-process fakes.

## Google (Calendar sync, Tasks sync, Gmail logging)

Keys: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_BASE_URL`, and
`INTEGRATION_KEY` (or `AUTH_SECRET`) to encrypt refresh tokens with AES-GCM.
Live sync is off until those values are set and each member completes Google's
consent screen; provider tests in this repository use in-process fakes.

1. In Google Cloud, create a Web OAuth client with redirect URI
   `<APP_BASE_URL>/api/integrations/google/callback`, and enable the Google
   Calendar API, Google Tasks API and (if used) Gmail API. `gmail.readonly` and
   `tasks` are restricted/ sensitive scopes: check Google's verification
   requirements before using them outside a Workspace-internal app.
2. Each member connects their own account in Settings → Integrations. Calendar
   and Tasks can be connected separately; both keep a local mapping in
   `EventSync`/`TaskSync` so retries do not duplicate Google items.

| Feature | Scope | What is stored |
|---|---|---|
| Calendar | `calendar.events` | Link between a CRM event and the Google copy. Personal Google events are never imported. |
| Tasks | `tasks` | Link between an assigned CRM task and `@default` Google Tasks list; marker in notes and `TaskSync` mapping. CRM edits win on conflict. |
| Gmail logging | `gmail.readonly` | On demand, per client: date, subject, sender. Up to 25 recent messages with that client's contacts. No bodies or attachments are requested. |

Revoke: Settings → Integrations → Disconnect deletes the stored token and asks
Google to revoke it. A grant revoked at Google removes the connection on next use.
Changing the encryption key requires everyone to reconnect. Logged email rows
are deleted when their client is permanently deleted.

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
digests, delivers queued email and push, and syncs Google Calendars and Google
Tasks. Locally: `pnpm jobs:run` (also runs Tasks sync when Google is configured).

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


