/**
 * Where a page of the built-in partner portal is when partners use another console
 * (PARTNER_PORTAL_URL): that console's address, told which instance and page the link was for.
 */
export function externalPortalUrl(
  portal: { url: string; appUrl: string },
  location: { pathname: string; program?: string },
): string {
  const url = new URL(portal.url);
  url.searchParams.set("instance", new URL(portal.appUrl).origin);
  url.searchParams.set("page", location.pathname);
  if (location.program) url.searchParams.set("program", location.program);
  return url.toString();
}
