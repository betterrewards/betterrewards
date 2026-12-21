CREATE TYPE "public"."program_material_kind" AS ENUM('image', 'text', 'link');--> statement-breakpoint
CREATE TABLE "program_material_files" (
	"material_id" text PRIMARY KEY NOT NULL,
	"data" "bytea" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "program_materials" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"kind" "program_material_kind" NOT NULL,
	"title" text NOT NULL,
	"body" text,
	"url" text,
	"mime_type" text,
	"size_bytes" integer,
	"hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "program_materials_kind_shape" CHECK (("program_materials"."kind" = 'text' and "program_materials"."body" is not null and "program_materials"."url" is null and "program_materials"."mime_type" is null and "program_materials"."size_bytes" is null and "program_materials"."hash" is null)
       or ("program_materials"."kind" = 'link' and "program_materials"."body" is null and "program_materials"."url" is not null and "program_materials"."mime_type" is null and "program_materials"."size_bytes" is null and "program_materials"."hash" is null)
       or ("program_materials"."kind" = 'image' and "program_materials"."body" is null and "program_materials"."url" is null and "program_materials"."mime_type" is not null and "program_materials"."size_bytes" > 0 and "program_materials"."hash" is not null))
);
--> statement-breakpoint
ALTER TABLE "program_material_files" ADD CONSTRAINT "program_material_files_material_id_program_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."program_materials"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "program_materials" ADD CONSTRAINT "program_materials_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "program_materials_program_created_idx" ON "program_materials" USING btree ("program_id","created_at");