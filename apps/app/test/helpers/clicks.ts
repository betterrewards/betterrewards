import type { ClickSecretsEnv } from "~/server/tracking/click-ids";

/** What click ids are sealed with where a test has no secret of its own. */
export const CLICK_ENV: ClickSecretsEnv = { AUTH_SECRET: "click-id-test-secret-of-32-chars!!" };
