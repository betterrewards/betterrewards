-- A customer discount lasts at most a year. A program from before that limit gets the year.
ALTER TABLE "programs" DROP CONSTRAINT "programs_discount_shape";--> statement-breakpoint
UPDATE "programs" SET "coupon_duration" = 'repeating', "coupon_duration_months" = 12 WHERE "coupon_duration" = 'forever';--> statement-breakpoint
ALTER TYPE "public"."coupon_duration" RENAME TO "coupon_duration_old";--> statement-breakpoint
CREATE TYPE "public"."coupon_duration" AS ENUM('once', 'repeating');--> statement-breakpoint
ALTER TABLE "programs" ALTER COLUMN "coupon_duration" SET DATA TYPE "public"."coupon_duration" USING "coupon_duration"::text::"public"."coupon_duration";--> statement-breakpoint
DROP TYPE "public"."coupon_duration_old";--> statement-breakpoint
ALTER TABLE "programs" ADD CONSTRAINT "programs_discount_shape" CHECK (("programs"."discount_bps" is null or "programs"."discount_bps" between 1 and 10000)
       and (("programs"."coupon_duration" = 'repeating') = ("programs"."coupon_duration_months" is not null)));
