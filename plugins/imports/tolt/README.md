# `@betterrewards/import-tolt`

Reads partners and customers from [Tolt](https://tolt.com) through its
[REST API](https://docs.tolt.com/api-reference/introduction), version 2, and hands them to the
instance's import as standard rows, the same rows a CSV file gives.

| File | What it holds |
|---|---|
| `src/index.ts` | the `ImportSource` the app lists |
| `src/client.ts` | the API: its paths, cursors and the shape of its answers |
| `src/rows.ts` | Tolt's data to standard rows, without network |

Two things to know before changing it:

- A customer's `id` is Tolt's own and starts with `cus_`, like one of Stripe's. The id in the
  payment provider is `customer_id`.
- Tolt's API returns the overrides of a flow without documenting how they are written. We only look
  for the id of a partner or link in them, and never read a rate.
