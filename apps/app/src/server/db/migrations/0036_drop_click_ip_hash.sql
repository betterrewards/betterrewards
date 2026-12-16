-- Nothing read the keyed IP hash: it was kept for a de-duplication that was never built.
ALTER TABLE "clicks" DROP COLUMN "ip_hash";
