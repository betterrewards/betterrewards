// What an owner tells about the product on its public page, besides name, website and logo: the
// limits shared by the form, the server and the Admin API. Client-safe.

export const TAGLINE_MAX = 60;
/** Limited Markdown, see lib/rich-text. */
export const ABOUT_MAX = 5000;
export const AUDIENCES_MAX = 6;
export const AUDIENCE_MAX = 30;

export const PRODUCT_IMAGES_MAX = 6;
export const PRODUCT_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const PRODUCT_IMAGE_CAPTION_MAX = 100;
/** The longest edge after the browser made it smaller: twice the size it is shown at. */
export const PRODUCT_IMAGE_MAX_DIMENSION = 1600;
/** The longest edge below which a picture looks blurred on the page. */
export const PRODUCT_IMAGE_MIN_DIMENSION = 600;

export const PRODUCT_IMAGE_PATH = "/api/brand/images";

/** A picture of the product as its public page shows it. */
export type ProductImage = {
  id: string;
  /** Changes with the file, so it can be cached for good. */
  url: string;
  caption: string | null;
  width: number;
  height: number;
};

/** "Founders, students,, Founders " as the labels it means: trimmed, once each, at most six. */
export function parseAudiences(text: string): string[] {
  const seen = new Map<string, string>();
  for (const part of text.split(/[,，、\n]/)) {
    const label = part.trim().replace(/\s+/g, " ").slice(0, AUDIENCE_MAX).trim();
    if (label && !seen.has(label.toLowerCase())) seen.set(label.toLowerCase(), label);
  }
  return [...seen.values()].slice(0, AUDIENCES_MAX);
}
