import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { readLocale, writeLocale } from "./locale.server";

export const getLocale = createServerFn({ method: "GET" }).handler(() => readLocale());

export const setLocale = createServerFn({ method: "POST" })
  .validator(z.object({ locale: z.enum(["en", "zh"]) }))
  .handler(({ data }) => writeLocale(data.locale));
