import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { readLocale, writeLocale } from "./locale.server";

export const getLocale = createServerFn({ method: "GET" }).handler(() => readLocale());

export const setLocale = createServerFn({ method: "POST" })
  .validator(z.object({ locale: z.enum(["en", "zh"]) }))
  .handler(async ({ data }) => {
    writeLocale(data.locale);
    const { currentUser } = await import("../server/auth/session.server");
    const user = await currentUser().catch(() => null);
    if (user) {
      const [{ getContext }, { rememberUserLocale }] = await Promise.all([
        import("../server/context"),
        import("../server/services/account"),
      ]);
      await rememberUserLocale(getContext().db, user.id, data.locale);
    }
  });
