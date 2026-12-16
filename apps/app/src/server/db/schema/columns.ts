import { customType, timestamp } from "drizzle-orm/pg-core";

export const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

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
