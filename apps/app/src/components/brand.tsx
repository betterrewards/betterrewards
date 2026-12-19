import { getRouteApi } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";

const root = getRouteApi("__root__");

/** The company running this instance. */
export function useBrand() {
  return root.useLoaderData().brand;
}

/** Hosting hints from the deployment environment (POWERED_BY, HOSTING_MANAGE_URL, HOSTING_NOTICE). */
export function useHostingEnv() {
  return root.useLoaderData().hosting;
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
 * How wide `name` sets in the display face, in ems: a CJK or full-width character takes about a
 * full em, anything else a little over half. Enough to pick a size without measuring the page.
 */
function nameEms(name: string): number {
  let ems = 0;
  for (const character of name) ems += (character.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.55;
  return ems;
}

/**
 * The size for the name in a narrow spot like the sidebar (about 6em of room at 25px): short
 * names keep the full size, longer ones step down and take a second line, so a company's name
 * is never cut short mid-word when it can fit.
 */
function fittedNameClass(name: string): string {
  const ems = nameEms(name);
  if (ems <= 6.2) return "text-[25px]";
  if (ems <= 14) return "text-[21px]";
  return "text-[18px]";
}

/**
 * The company's logo and name; the product name until the owner has set them. `logoClassName`
 * sizes the logo where the name is set larger than body text. `fit` is for narrow, fixed-width
 * spots (the sidebar): the name sets its own size from its length and wraps to two lines
 * instead of running past the edge.
 */
export function BrandMark({
  logoClassName = "size-7",
  className = "gap-2",
  fit = false,
}: {
  logoClassName?: string;
  className?: string;
  fit?: boolean;
}) {
  const t = useTranslations("common");
  const brand = useBrand();
  const name = brand.name || t("appName");
  return (
    <span className={`${fit ? "flex w-full" : "inline-flex"} min-w-0 items-center ${className}`}>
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
      {fit ? (
        <span
          title={name}
          className={`line-clamp-2 min-w-0 leading-[1.1] text-balance break-words ${fittedNameClass(name)}`}
        >
          {name}
        </span>
      ) : (
        <span className="truncate">{name}</span>
      )}
    </span>
  );
}
