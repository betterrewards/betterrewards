-- The owner's display currency, and the reference rates reports are converted at.
ALTER TABLE "settings" ADD COLUMN "display_currency" text;--> statement-breakpoint
CREATE TABLE "exchange_rates" (
	"currency" text PRIMARY KEY NOT NULL,
	"per_eur" double precision NOT NULL,
	"rate_date" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
