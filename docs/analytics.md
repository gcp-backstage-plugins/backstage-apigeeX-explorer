# The traffic of the proxies (Apigee Analytics)

What the plugin reads to tell which proxies have calls, what Google documents of it, and what it does not. Pages read on
2026-12-27.

## What is read

One `GET` per environment and page:
`/v1/organizations/{org}/environments/{env}/stats/apiproxy` with `select=sum(message_count),sum(is_error)`,
`timeUnit=day`, a `timeRange` in GMT, `sortby`, `limit` and `offset`
([stats.get](https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/organizations.environments.stats/get)),
under the permission `apigee.environments.getStats`.

`message_count` is the "Total number of API calls processed by Apigee in the specified time period", `is_error` the
"Total number of times API proxies failed"
([analytics reference](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/analytics-reference)).

## What Google documents

| Subject | Documented | Page |
|---|---|---|
| Delay | "it may take up to 10 minutes for the data to appear in dashboards, custom reports, and management API calls" | [metrics API](https://docs.cloud.google.com/apigee/docs/api-platform/analytics/use-analytics-api-measure-api-program-performance) |
| Calls | 100 a minute to the metrics API | [limits](https://docs.cloud.google.com/apigee/docs/api-platform/reference/limits) |
| Range of one request | 92 days for Apigee (14 for hybrid) | [limits](https://docs.cloud.google.com/apigee/docs/api-platform/reference/limits) |
| Asynchronous queries | 300 a day, 365 days; not used by the plugin | [limits](https://docs.cloud.google.com/apigee/docs/api-platform/reference/limits) |
| Pay-as-you-go | the API Analytics add-on must be enabled per environment; data is then kept 14 months, deleted within 30 days of disabling; Base environments cannot enable it | [add-on](https://docs.cloud.google.com/apigee/docs/api-platform/reference/manage-analytics-add-on) |
| Subscription 2024 | 14 months in Standard, Enterprise and Enterprise Plus | [entitlements](https://docs.cloud.google.com/apigee/docs/api-platform/reference/subscription-entitlements) |
| Subscription 2021 | 30 days (Standard), 3 months (Enterprise), 14 months (Enterprise Plus); 14 months with the data pack | [entitlements](https://docs.cloud.google.com/apigee/docs/api-platform/reference/subscription-entitlements) |

The [observability page](https://docs.cloud.google.com/apigee/docs/api-platform/get-started/understand-apigee-observability)
gives 60 days, 90 days and 14 months for the three plans: the pages do not agree. **The retention of an organisation is
therefore never assumed**: the plugin concludes nothing about a day for which the environment shows no data at all.

## Not documented

The plugin takes the reading that cannot turn missing data into "no calls". These are tried against the recorded
fixtures and a stub only, never a real organisation:

- what the API answers for days older than the retention, or before the add-on was enabled (nothing is assumed: see
  above);
- what it answers for an environment without Analytics (any refused request is "not to be had");
- whether `limit` counts proxies or data points, and whether a short page is the last (one more request is sent;
  overlapping pages make the read partial);
- the order of rows that tie on `sortby`, and so whether pages are stable;
- whether a day without traffic is returned as a zero bucket, or not at all;
- whether results are sampled or truncated, and how a truncation is told (any `metaData.errors` refuses the answer);
- the status and body of an exhausted quota beyond HTTP 429.
