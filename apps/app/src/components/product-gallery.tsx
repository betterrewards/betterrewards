import { useTranslations } from "use-intl";
import type { ProductImage } from "~/lib/product-page";

/** The product's pictures in a row that scrolls sideways, all as tall as each other. */
export function ProductGallery({ images, label }: { images: ProductImage[]; label: string }) {
  if (images.length === 0) return null;
  return (
    <ul
      // Focusable, so it scrolls with the arrow keys too.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      aria-label={label}
      className="m-0 flex snap-x snap-mandatory list-none gap-3 overflow-x-auto rounded-lg p-0 pb-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {images.map((image, index) => (
        <li key={image.id} className="flex-none snap-start">
          <figure className="m-0 grid w-min gap-2">
            <img
              src={image.url}
              alt={image.caption ?? ""}
              width={image.width}
              height={image.height}
              loading={index === 0 ? undefined : "lazy"}
              className="h-48 w-auto max-w-none rounded-lg border object-cover sm:h-64"
            />
            {image.caption ? (
              <figcaption className="text-xs text-muted-foreground">{image.caption}</figcaption>
            ) : null}
          </figure>
        </li>
      ))}
    </ul>
  );
}

/** Who the product is for, as the owner put it. */
export function AudienceLabels({ labels }: { labels: string[] }) {
  const t = useTranslations("productPage");
  if (labels.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={t("audiences")}>
      {labels.map((label) => (
        <li key={label} className="rounded-full border px-2.5 py-1 text-xs">
          {label}
        </li>
      ))}
    </ul>
  );
}
