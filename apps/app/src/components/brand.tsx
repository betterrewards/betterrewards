import { getRouteApi } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";

const root = getRouteApi("__root__");

/** The company running this instance. */
export function useBrand() {
  return root.useLoaderData().brand;
}

/** The company's logo; renders nothing when it cannot be loaded. */
export function BrandLogo({ src, className }: { src: string; className: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      className={className}
      // A server-rendered image can fail before React attaches onError.
      ref={(image) => {
        if (image?.complete && image.naturalWidth === 0) setFailed(true);
      }}
      onError={() => setFailed(true)}
    />
  );
}

/** The company's logo and name; the product name until the owner has set them. */
export function BrandMark() {
  const t = useTranslations("common");
  const brand = useBrand();
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {brand.logoUrl ? (
        <BrandLogo src={brand.logoUrl} className="size-7 flex-none rounded object-contain" />
      ) : null}
      <span className="truncate">{brand.name || t("appName")}</span>
    </span>
  );
}
