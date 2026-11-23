CREATE TABLE "commission_entry_items" (
	"entry_id" text NOT NULL,
	"position" integer NOT NULL,
	"stripe_product_id" text,
	"amount" integer NOT NULL,
	"eligible" boolean NOT NULL,
	CONSTRAINT "commission_entry_items_entry_id_position_pk" PRIMARY KEY("entry_id","position")
);
--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "requested_code" text;--> statement-breakpoint
ALTER TABLE "commission_entry_items" ADD CONSTRAINT "commission_entry_items_entry_id_commission_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."commission_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "partners_requested_code_unique" ON "partners" USING btree (lower("requested_code"));