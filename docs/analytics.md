# The traffic of the proxies (Apigee Analytics)

What the plugin reads to tell which proxies have calls, what Google documents of it, and what it does not. Pages read on
2026-12-28.

## What is read

One `GET` per environment and page:
`/v1/organizations/{org}/environments/{env}/stats/apiproxy` with `select=sum(message_count),sum(is_error)`,
`timeUnit=day`, a `timeRange` in GMT, `sortby`, `limit` and `offset`
([stats.get](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.stats/get)),
under the permission `apigee.environments.getStats`. Before them, one request per range for the **total of the
environment**, `…/stats/` with no dimension, over the same range ("Omit the dimension to return raw metrics
for the entire organization and environment",
[metrics API](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/use-analytics-api-measure-api-program-performance)).

`message_count` is the "Total number of API calls processed by Apigee in the specified time period", `is_error` the
"Total number of times API proxies failed"
([analytics reference](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/analytics-reference)).

## What Google documents

| Subject | Documented | Page |
|---|---|---|
| Delay | "it may take up to 10 minutes for the data to appear in dashboards, custom reports, and management API calls" | [metrics API](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/use-analytics-api-measure-api-program-performance) |
| Calls | 100 a minute to the metrics API | [limits](https://docs.cloud.google.com/apigee/docs/api-platform/reference/limits) |
| Range of one request | 92 days for Apigee (14 for hybrid) | [limits](https://docs.cloud.google.com/apigee/docs/api-platform/reference/limits) |
| Range, another page | "Use the `timeRange` (6 months max) query parameter": longer than the 92 days above; the plugin asks 92 at most | [metrics API](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/use-analytics-api-measure-api-program-performance) |
| Delay, another page | Analytics data "may be slightly delayed (by less than an hour) compared to the data displayed by API Monitoring" | [observability](https://docs.cloud.google.com/apigee/docs/api-platform/get-started/understand-apigee-observability) |
| Add-on not enabled | "you will see an error that you are unable to access this API"; neither its status nor its body is given | [metrics API](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/use-analytics-api-measure-api-program-performance) |
| `(not set)` | on the API proxy dimension: a malformed call that "never reached the proxy" | [not set](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/why-am-i-seeing-analytics-entity-named-not-set) |
| Asynchronous queries | 300 a day, 365 days; not used by the plugin | [limits](https://docs.cloud.google.com/apigee/docs/api-platform/reference/limits) |
| Pay-as-you-go | the API Analytics add-on must be enabled per environment; data is then kept 14 months, deleted within 30 days of disabling; Base environments cannot enable it | [add-on](https://docs.cloud.google.com/apigee/docs/api-platform/reference/manage-analytics-add-on) |
| Subscription 2024 | 14 months in Standard, Enterprise and Enterprise Plus | [entitlements](https://docs.cloud.google.com/apigee/docs/api-platform/reference/subscription-entitlements) |
| Subscription 2021 | 30 days (Standard), 3 months (Enterprise), 14 months (Enterprise Plus); 14 months with the data pack | [entitlements](https://docs.cloud.google.com/apigee/docs/api-platform/reference/subscription-entitlements) |

The [observability page](https://docs.cloud.google.com/apigee/docs/api-platform/get-started/understand-apigee-observability)
gives 60 days, 90 days and 14 months for the three plans: the pages do not agree. **The retention of an organisation is
therefore never assumed**: the plugin concludes nothing about a day for which the environment shows no data at all.

## What is kept, and from which day it counts

With `apigeeExplorer.usage.enabled` (off by default), each environment is read on the `usage` schedule: the longest
window the first time, then from the day before the last one. One row per proxy and day with calls is kept, for 100
days, and the last call of each proxy for as long as the database.

An API with no data for a day, for lack of retention or of the add-on, answers like a day without calls. So
(proposed, `docs/DECISIONS.md` › `usage.coverage`):

- an environment is covered from the first day it shows a call, never before;
- after more than 7 days without any call in the whole environment, what is before is not covered; with no call in the
  last 7 days, nothing is;
- a read that failed or is not whole adds no day and removes none; the days it skips are never covered.

The last call of a proxy that left the inventory is kept 180 days.

## Per environment, and a candidate only everywhere

A verdict is about one proxy in one environment. Each proxy says where a rule names it with no call read
(`unusedIn`) and where calls are known (`usedIn`). It is a `candidate` only when unused **everywhere** it is deployed
(proposed, `docs/DECISIONS.md` › `usage.candidate`): what is used in one place is not to be removed everywhere.

Verdicts are `unknown`, and every answer says why in `silencedBy`:

| What happened | Which proxies |
|---|---|
| Deployed where the inventory reads nothing (environment not configured) | those deployed there, in that environment (`environment-not-read`) |
| The traffic of an environment was refused, failed or not read whole | those deployed there, in that environment |
| The inventory refused an environment, or may miss proxies (`inventory-partial`) | all |
| Its oldest part older than `usage.inventoryMaxAgeHours` (36), or stored by an earlier release | all |
| `spaces.json` not read; with exceptions by annotation on, the catalog late or down | all |
| An exception annotation that cannot be applied (unreadable, disputed, outside the Space, on a System, unknown organisation), or a class nobody defined | those it names |

A window longer than the days read has no figure at all: never "0 calls".

The candidates are computed once at a time and kept until the inventory, the traffic or the exceptions change, or
something gets too old.

## A number only when one was read

- A row is read only when every day of it has both a count of calls and a count of errors, each a whole number written
  as text, on a day of the range asked, given once. Anything else refuses the whole environment.
- A day outside the range refuses the answer: a `timestamp` that is not in milliseconds ends there.
- **Never today.** "No call" is proved through yesterday at most, and every verdict says through which day. The day
  that is not over is marked `partial`: its calls prove a use, its absence proves nothing.
- The total is asked **before** the rows, over the same range. A day that was over must add up exactly. For today, rows
  that hold less than the total had already counted mean that today was cut: the read is "partial" and nothing is
  concluded until the next reading.
- An empty answer, a total without proxies, an environment without any data or an empty range is "nothing was said",
  never "no traffic": the environment is unknown.
- **The rows are compared with the total**, day by day, calls and errors. A difference means the listing is not whole,
  or changed while it was read: the read is "partial" and says on which day. So is it when the total cannot be read.
- A listing that reaches `limit` (by rows or by days: what `limit` counts is not known), or has rows after a short
  page, is whole only if the total proves it (proposed, `docs/DECISIONS.md` › `usage.total-check`). Without that proof it is "partial". A row named `(other)` makes it
  "partial" whatever the total.
- Every "partial" says why.
- A row named `(not set)` is no proxy.

## Not documented

The plugin takes the reading that cannot turn missing data into "no calls". These are tried against the recorded
fixtures and a simulated API only (`analyticsSimulator.ts`, whose answers say that they are simulated), never a real
organisation ([#175](https://github.com/gcp-backstage-plugins/backstage-apigeeX-explorer/issues/175)):

- what the API answers for days older than the retention, or before the add-on was enabled;
- the status and body for an environment without the add-on (any refused request makes it unknown);
- whether `limit` counts proxies or days, its largest value, and whether a lower cap applies silently;
- what `offset` counts, and the order of rows that tie on `sortby`;
- whether a day without traffic is returned as a zero bucket, or not at all. **A day left out by the API reads as a day
  without calls**: the plugin cannot tell them apart;
- what a row named `(other)` is;
- whether results are sampled, and whether the total of an environment always equals the sum of its rows;
- the status and body of an exhausted quota beyond HTTP 429.

## Size

Measured on PostgreSQL 16 with 30 environments, 5,000 proxies and 90 days of calls (13.5 million rows, 1.9 GB),
inside the test runner: a page of 100 proxies of a Space in under half a second, of 1,000 in about 3 s; the candidates
of the whole organization about 10 s and 0.9 GB more the first time, whether one or six readers ask, then under 0.2 s
a page until something changes. The database adds the days up and proxies are judged 250 at a time.
