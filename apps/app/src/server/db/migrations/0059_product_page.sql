CREATE TABLE "product_image_files" (
	"tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL,
	"image_id" text PRIMARY KEY NOT NULL,
	"data" "bytea" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "product_image_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_images" (
	"tenant_id" text DEFAULT coalesce(nullif(current_setting('app.tenant_id', true), ''), 'default') NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"position" integer NOT NULL,
	"caption" text,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_images_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "product_images_positive" CHECK ("product_images"."size_bytes" > 0 and "product_images"."width" > 0 and "product_images"."height" > 0)
);
--> statement-breakpoint
ALTER TABLE "product_images" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "tagline" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "audiences" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "product_image_files" ADD CONSTRAINT "product_image_files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_image_files" ADD CONSTRAINT "product_image_files_image_fk" FOREIGN KEY ("tenant_id","image_id") REFERENCES "public"."product_images"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_image_files_tenant_idx" ON "product_image_files" USING btree ("tenant_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_image_files" AS PERMISSIVE FOR ALL TO public USING ("product_image_files"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("product_image_files"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_images" AS PERMISSIVE FOR ALL TO public USING ("product_images"."tenant_id" = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK ("product_images"."tenant_id" = nullif(current_setting('app.tenant_id', true), ''));