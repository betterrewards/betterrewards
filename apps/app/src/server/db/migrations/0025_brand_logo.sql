-- Uploaded brand logo stored separately from settings so routine settings reads stay small.
CREATE TABLE "brand_logos" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"hash" text NOT NULL,
	"data_base64" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_logos_singleton" CHECK ("brand_logos"."id" = 1),
	CONSTRAINT "brand_logos_size_positive" CHECK ("brand_logos"."size_bytes" > 0)
);
