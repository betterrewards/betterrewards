import { getRouteApi } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";

const root = getRouteApi("__root__");

/** The company running this instance. */
export function useBrand() {
  return root.useLoaderData().brand;
}

/** The company's logo; with `fallbackName`, a lettered tile instead of nothing when it is missing. */
export function BrandLogo({
  src,
  className,
  fallbackName,
}: {
  src: string;
  className: string;
  fallbackName?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!failed) {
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
  if (!fallbackName?.trim()) return null;
  return (
    <span
      aria-hidden
      className={`${className} flex items-center justify-center bg-chart-2 font-display text-sm text-[#17183b]`}
    >
      {fallbackName.trim().charAt(0).toUpperCase()}
    </span>
  );
}

/**
 * The company's logo and name; the product name until the owner has set them. `logoClassName`
 * sizes the logo where the name is set larger than body text.
 */
export function BrandMark({
  logoClassName = "size-7",
  className = "gap-2",
}: {
  logoClassName?: string;
  className?: string;
}) {
  const t = useTranslations("common");
  const brand = useBrand();
  return (
    <span className={`inline-flex min-w-0 items-center ${className}`}>
      {brand.logoUrl ? (
        <BrandLogo
          src={brand.logoUrl}
          fallbackName={brand.name}
          className={`${logoClassName} flex-none rounded object-contain`}
        />
      ) : (
        <span
          aria-hidden
          className={`${logoClassName} flex flex-none items-center justify-center rounded bg-chart-2 font-display text-sm text-[#17183b]`}
        >
          {(brand.name.trim() || t("appName")).charAt(0).toUpperCase()}
        </span>
      )}
      <span className="truncate">{brand.name || t("appName")}</span>
    </span>
  );
}
