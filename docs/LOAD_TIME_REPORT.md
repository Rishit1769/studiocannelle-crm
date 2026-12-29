# Main-screen load times

Local Chromium measurement (1366x900, production build, loopback test database with
40 clients, 40 contacts, 20 tasks, 20 meetings, 10 call notes and 10 notes).
Each figure is the median of five navigations from a fresh document to `main h1`
visible with loading skeletons gone. Browser HTTP cache is disabled in both
contexts so the comparison isolates the app's service-worker static cache.

- Before: service-worker caching blocked.
- After: warm service-worker cache from `public/sw.js` serving `/_next/static/*`.

| Screen | Before ms | After ms | Change | Before KB | After KB |
|---|---:|---:|---:|---:|---:|
| `/` | 75 | 90 | -20.0% | 21 | 26 |
| `/clients` | 64 | 67 | -4.7% | 11 | 11 |
| `/pipeline` | 204 | 183 | +10.3% | 44 | 54 |
| `/calendar` | 159 | 127 | +20.1% | 18 | 20 |
| `/follow-ups` | 95 | 74 | +22.1% | 26 | 17 |
| `/tasks` | 110 | 107 | +2.7% | 27 | 29 |
| `/calls` | 85 | 84 | +1.2% | 28 | 19 |
| `/notes` | 74 | 80 | -8.1% | 24 | 20 |
| `/invoices` | 76 | 80 | -5.3% | 19 | 20 |
| **Total (sum of medians)** | **942** | **892** | **+5.3% overall** | | |

The service-worker cache helps the larger static bundles (pipeline, calendar,
follow-ups) most; small screens are dominated by API/tree time and show
millisecond-level run-to-run noise. Repeat with:

```bash
pnpm exec tsx scripts/perf/load-times.ts
```

Run it only against a loopback test application (`E2E_BASE_URL`, default
`http://127.0.0.1:3100`).
