-- Store purchases look an app account up on either platform, ignoring case (a user who enters a
-- code on an iPhone and subscribes on an Android phone is the same customer).
CREATE INDEX "mobile_attribution_tokens_account_idx" ON "mobile_attribution_tokens" USING btree (lower("external_account_id"));
