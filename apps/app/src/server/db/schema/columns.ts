import { bigint, customType, timestamp } from "drizzle-orm/pg-core";

export const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/**
 * An amount of money in the currency's minor units. 64 bits: 2^31 is only IDR 21 million (about
 * USD 1,300). Read as a number, exact up to 2^53.
 */
export const minorUnits = (name: string) => bigint(name, { mode: "number" });

/** Raw bytes (an uploaded file): a third smaller than base64 text and no decoding to serve it. */
export const bytea = customType<{ data: Buffer<ArrayBuffer>; driverData: Buffer<ArrayBuffer> }>({
  dataType: () => "bytea",
});

export const createdAt = () => timestamptz("created_at").notNull().defaultNow();

export const updatedAt = () =>
  timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
