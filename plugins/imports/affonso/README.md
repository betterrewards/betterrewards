# `@betterrewards/import-affonso`

Reads partners and customers from [Affonso](https://affonso.io) through its
[REST API](https://docs.affonso.io/api/introduction.md) and hands them to the instance's import as
standard rows, the same rows a CSV file gives.

| File | What it holds |
|---|---|
| `src/index.ts` | the `ImportSource` the app lists |
| `src/client.ts` | the API: key, pages, rate limits, errors, and the shape of its answers |
| `src/rows.ts` | Affonso's data to standard rows, without network |
