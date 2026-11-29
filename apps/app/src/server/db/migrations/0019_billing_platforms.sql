CREATE TABLE IF NOT EXISTS "billing_provider_platforms" (
  "provider" text PRIMARY KEY NOT NULL,
  "platforms" text[] DEFAULT '{}'::text[] NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
