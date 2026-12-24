CREATE TYPE "public"."click_source_kind" AS ENUM('referrer', 'channel', 'ad');--> statement-breakpoint
CREATE TABLE "click_daily" (
	"tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL,
	"partner_id" text NOT NULL,
	"day" date NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"visits" integer DEFAULT 0 NOT NULL,
	"code_entries" integer DEFAULT 0 NOT NULL,
	"last_click_at" timestamp with time zone NOT NULL,
	CONSTRAINT "click_daily_partner_id_day_tenant_id_pk" PRIMARY KEY("partner_id","day","tenant_id")
);
--> statement-breakpoint
ALTER TABLE "click_daily" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "click_sources_daily" (
	"tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL,
	"partner_id" text NOT NULL,
	"day" date NOT NULL,
	"kind" "click_source_kind" NOT NULL,
	"value" text NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"visits" integer DEFAULT 0 NOT NULL,
	"landing_page" text,
	CONSTRAINT "click_sources_daily_partner_id_day_kind_value_tenant_id_pk" PRIMARY KEY("partner_id","day","kind","value","tenant_id")
);
--> statement-breakpoint
ALTER TABLE "click_sources_daily" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "click_daily" ADD CONSTRAINT "click_daily_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "click_daily" ADD CONSTRAINT "click_daily_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "click_sources_daily" ADD CONSTRAINT "click_sources_daily_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "click_sources_daily" ADD CONSTRAINT "click_sources_daily_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."partners"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "click_daily_tenant_idx" ON "click_daily" USING btree ("tenant_id","day");--> statement-breakpoint
CREATE INDEX "click_daily_day_idx" ON "click_daily" USING btree ("day");--> statement-breakpoint
CREATE INDEX "click_sources_daily_tenant_idx" ON "click_sources_daily" USING btree ("tenant_id","day");--> statement-breakpoint
CREATE INDEX "click_sources_daily_ads_idx" ON "click_sources_daily" USING btree ("day") WHERE "click_sources_daily"."kind" = 'ad';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "click_daily" AS PERMISSIVE FOR ALL TO public USING ("click_daily"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("click_daily"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "click_sources_daily" AS PERMISSIVE FOR ALL TO public USING ("click_sources_daily"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("click_sources_daily"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));