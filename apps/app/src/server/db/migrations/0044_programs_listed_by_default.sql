-- `listed` now means discoverable without the join link (the `/` directory, the sitemap, the
-- portal, partner directories), so programs are listed unless the owner makes one invite-only.
-- Every program was on the `/` directory before, so every existing one stays listed.
ALTER TABLE "programs" ALTER COLUMN "listed" SET DEFAULT true;--> statement-breakpoint
UPDATE "programs" SET "listed" = true;
