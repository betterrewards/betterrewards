import { getRouteApi } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { BetterRewardsLockup } from "~/components/better-rewards-logo";

const root = getRouteApi("__root__");

/** The company running this instance. */
export function useBrand() {
  return root.useLoaderData().brand;
}

/** Hosting hints from the deployment environment (POWERED_BY, CUSTOM_FAVICON, …). */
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
 * the surrounding text colour (light on dark surfaces, dark on light ones), so it stays apart
 * from the account avatar and the coloured badges.
 */
function LetterTile({ className, letter }: { className: string; letter: string }) {
  return (
    <span
      aria-hidden
      className={`${className} isolate flex items-center justify-center bg-current`}
    >
      {/* White in difference mode reads as the tile's inverse either way round. */}
      <span className="font-display text-sm text-white mix-blend-difference">
        {letter.trim().charAt(0).toUpperCase()}
      </span>
    </span>
  );
}

/**
 * The company's logo and name; the Better Rewards logo until the owner has set them.
 * `logoClassName` sizes the company's logo where the name is set larger than body text. `fit` is
 * for narrow, fixed-width spots (the sidebar): the name wraps to two lines instead of running past
 * the edge.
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
  const name = brand.name.trim() || t("appName");
  if (!brand.name.trim() && !brand.logoUrl) {
    return <BetterRewardsLockup className={fit ? "h-4" : "h-[18px]"} />;
  }
  return (
    <span
      className={`${fit ? "flex w-full" : "inline-flex"} min-w-0 items-center text-foreground ${className}`}
    >
      {brand.logoUrl ? (
        <BrandLogo
          src={brand.logoUrl}
          fallbackName={brand.name}
          className={`${logoClassName} flex-none rounded object-contain`}
        />
      ) : (
        <LetterTile className={`${logoClassName} flex-none rounded`} letter={name} />
      )}
      {fit ? (
        <span
          title={name}
          className="line-clamp-2 min-w-0 type-section leading-5 text-balance break-words"
        >
          {name}
        </span>
      ) : (
        <span className="truncate">{name}</span>
      )}
    </span>
  );
}
