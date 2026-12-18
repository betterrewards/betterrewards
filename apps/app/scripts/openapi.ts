// Prints the Admin API's OpenAPI document (what /api/v1/openapi.json serves), for the release.
import { openApiDocument } from "../src/server/api/openapi";

process.stdout.write(`${JSON.stringify(openApiDocument(), null, 2)}\n`);
