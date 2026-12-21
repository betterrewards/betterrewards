ALTER TABLE "webhook_endpoints" ADD COLUMN "kind" text DEFAULT 'webhook' NOT NULL;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD COLUMN "url_encrypted" text;--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_kind" CHECK ("webhook_endpoints"."kind" in ('webhook', 'slack', 'discord'));--> statement-breakpoint
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_kind_url" CHECK (("webhook_endpoints"."kind" = 'webhook') = ("webhook_endpoints"."url_encrypted" is null));