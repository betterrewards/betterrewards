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
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;
  if (!failed) {
    return (
      <img
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        className={className}
        // A server-rendered image can fail before React attaches onError.
        ref={(image) => {
          if (image?.complete && image.naturalWidth === 0) setFailedSrc(src);
        }}
        onError={() => setFailedSrc(src)}
      />
    );
  }
  if (!fallbackName?.trim()) return null;
  return <LetterTile className={className} letter={fallbackName} />;
}

/**
 * A black-and-white tile with the company's initial, for when there is no logo. It is filled with
 * the surrounding text colour (cream on the blue headers, ink on light pages), so it stays apart
 * from the account avatar and the coloured badges.
 */
function LetterTile({ className, letter }: { className: string; letter: string }) {
  return (
    <span
      aria-hidden
      className={`${className} isolate flex items-center justify-center bg-current`}
    >
      {/* White in difference mode reads as the tile's inverse: ink on cream, cream on ink. */}
      <span className="font-display text-sm text-white mix-blend-difference">
        {letter.trim().charAt(0).toUpperCase()}
      </span>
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
        <LetterTile
          className={`${logoClassName} flex-none rounded`}
          letter={brand.name.trim() || t("appName")}
        />
      )}
      <span className="truncate">{brand.name || t("appName")}</span>
    </span>
  );
}
