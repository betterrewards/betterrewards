-- Uploaded files as bytes, not base64 text: a third smaller, and served without decoding.
ALTER TABLE "brand_logos" ALTER COLUMN "data_base64" SET DATA TYPE bytea USING decode("data_base64", 'base64');--> statement-breakpoint
ALTER TABLE "brand_logos" RENAME COLUMN "data_base64" TO "data";--> statement-breakpoint
ALTER TABLE "partner_proof_files" ALTER COLUMN "data_base64" SET DATA TYPE bytea USING decode("data_base64", 'base64');--> statement-breakpoint
ALTER TABLE "partner_proof_files" RENAME COLUMN "data_base64" TO "data";
