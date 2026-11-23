import { getRouteApi } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

const root = getRouteApi("__root__");

/** The company running this instance. */
export function useBrand() {
  return root.useLoaderData().brand;
}

/** The company's logo and name; the product name until the owner has set them. */
export function BrandMark() {
  const t = useTranslations("common");
  const brand = useBrand();
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {brand.logoUrl ? (
        <img
          src={brand.logoUrl}
          alt=""
          referrerPolicy="no-referrer"
          className="size-7 flex-none rounded object-contain"
        />
      ) : null}
      <span className="truncate">{brand.name || t("appName")}</span>
    </span>
  );
}
