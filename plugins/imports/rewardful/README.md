# `@betterrewards/import-rewardful`

Reads partners and customers from [Rewardful](https://www.rewardful.com) through its
[REST API](https://developers.rewardful.com/rest-api/overview) and hands them to the instance's
import as standard rows, the same rows a CSV file gives.

| File | What it holds |
|---|---|
| `src/index.ts` | the `ImportSource` the app lists |
| `src/client.ts` | the API: its paths, pages and the shape of its answers |
| `src/rows.ts` | Rewardful's data to standard rows, without network |

The secret goes in as the user name of HTTP Basic Auth. Rewardful allows 45 requests in 30 seconds
and lists at most 100 items per request, so 10,000 customers take about a minute.
