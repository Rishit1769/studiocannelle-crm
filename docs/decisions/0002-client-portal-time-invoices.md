# Client portal access model, time tracking and invoices

Date: 2026-12-28

## Client portal

The plan requires a separate documented access model before any client portal.

- **No account and no role.** A portal link is not a user. It cannot sign in,
  and no internal API accepts it.
- **One project, read only.** It shows the project name, client brand name,
  project status, delivery status, deadline and milestone titles, states and
  dates. It never shows notes, amounts, invoices, files, tasks, time or people.
- **Secret link.** A random token; only its hash is stored. The link is shown
  once, expires after 1–180 days (30 by default) and can be revoked at once.
  It also stops working when the project or client is in Trash.
- **Exposure.** Anyone who has the link can open it. The token is part of the
  URL, so it can appear in browser history and in hosting request logs. The
  page sends `no-store` and `no-referrer`, asks not to be indexed and is rate
  limited per address.
- Milestone titles are visible to the client: write them accordingly.

Client sign-in, uploads, comments and approvals are not included.

## Time tracking

Entries belong to a project and a member, in minutes per day. Removal is soft.

## Invoices

Payment tracking only: number, amount, currency, status, dates and a link to
the document in an accounting tool. No ledger, tax calculation or payment
processing. Invoices are voided, not deleted.
