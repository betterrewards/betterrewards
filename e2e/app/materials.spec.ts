import { eq } from "drizzle-orm";
import {
  programMaterials,
  programs,
  referralCodes,
} from "../../apps/app/src/server/db/schema/index";
import { expect, test } from "../fixtures";
import { seedFinishedSetup, seedPartner, seedProgram } from "../support/seed";

// Materials: the owner adds one of each kind (a failed image upload keeps the typed
// title), an approved partner sees their own link and code filled in and can fetch
// the image, and somebody signed out gets the same 404 as a missing id — even with
// the image's ETag in hand, because access is checked before any 304.

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

test("the owner adds materials and a partner posts them with their own link", async ({
  db,
  ownerId,
  signedIn,
  request,
}) => {
  await seedFinishedSetup(db);
  const program = await seedProgram(db, ownerId, {
    promoNotes: "Say what it does; never promise earnings.",
  });
  const partnerId = await seedPartner(db, {
    programId: program.id,
    ownerId,
    name: "Ada Example",
    email: "ada@example.com",
  });
  const [codeRow] = await db
    .select({ code: referralCodes.code })
    .from(referralCodes)
    .where(eq(referralCodes.partnerId, partnerId));
  const code = codeRow?.code ?? "";
  expect(code).not.toBe("");

  const owner = await signedIn("owner@acme.example.com");
  await owner.goto("/admin/materials");
  await expect(owner.getByRole("heading", { name: "Materials" })).toBeVisible();
  await expect(
    owner.getByText(
      "No materials yet. Add text, a link or an image your partners can copy and post as-is.",
    ),
  ).toBeVisible();
  // The tabs flag Materials, and the sidebar still calls this page Programs.
  const tabs = owner.locator('nav[aria-label="Section navigation"]');
  await expect(tabs.getByRole("link", { name: "Materials" })).toHaveAttribute(
    "data-status",
    "active",
  );
  await expect(owner.locator('aside nav a[href="/admin/programs"]')).toHaveAttribute(
    "data-current",
    "true",
  );
  await expect(owner.locator('nav[aria-label="Breadcrumb"]')).toContainText("Programs");

  // A text material, previewed with an example partner's link and code.
  await owner.getByRole("button", { name: "Add material" }).click();
  await owner.getByLabel("Title").fill("Spring caption");
  await owner.getByLabel("Text").fill("Try it today: {link} (code {code})");
  await expect(owner.getByText(/via=example/)).toBeVisible();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "Spring caption" })).toBeVisible();
  await expect(owner.getByLabel("Title")).toHaveCount(0);

  // A link material on the bare host (the destination is www.): the preview stamps
  // the example partner's via onto it, keeping the query and the #part.
  await owner.getByRole("button", { name: "Add material" }).click();
  await owner.getByLabel("Kind").selectOption("link");
  await owner.getByLabel("Title").fill("Pricing page");
  await owner.getByLabel("Page on your site").fill("https://saas.example.com/pricing?plan=pro#top");
  await expect(owner.getByText(/plan=pro&via=example#top/)).toBeVisible();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "Pricing page" })).toBeVisible();

  // An image material: an SVG is refused and the typed title stays for the next try.
  await owner.getByRole("button", { name: "Add material" }).click();
  await owner.getByLabel("Kind").selectOption("image");
  await owner.getByLabel("Title").fill("Spring banner");
  const fileInput = owner.locator('input[type="file"]');
  await fileInput.setInputFiles({
    name: "banner.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
  });
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByText("Only PNG, JPEG, and WebP images are supported")).toBeVisible();
  await expect(owner.getByLabel("Title")).toHaveValue("Spring banner");
  await fileInput.setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: PNG_1X1 });
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "Spring banner" })).toBeVisible();
  await expect(owner.getByRole("img", { name: "Spring banner" })).toBeVisible();

  // The approved partner: notes first (as Notes for partners), then their materials
  // with their own link and code in them.
  const partner = await signedIn("ada@example.com");
  await partner.goto("/portal/links");
  const notesHeading = partner.getByRole("heading", { name: "Notes for partners" });
  const materialsHeading = partner.getByRole("heading", { name: "Materials" });
  await expect(notesHeading).toBeVisible();
  await expect(partner.getByText("Say what it does; never promise earnings.")).toBeVisible();
  await expect(materialsHeading).toBeVisible();
  const notesBox = await notesHeading.boundingBox();
  const materialsBox = await materialsHeading.boundingBox();
  expect(notesBox && materialsBox && notesBox.y < materialsBox.y).toBe(true);
  await expect(
    partner.getByText(`Try it today: https://www.saas.example.com/?via=${code} (code ${code})`),
  ).toBeVisible();
  await expect(partner.getByRole("button", { name: "Copy text" })).toBeVisible();
  const builtLink = partner.locator("code", { hasText: `plan=pro&via=${code}` });
  await expect(builtLink).toBeVisible();
  await expect(builtLink).toContainText("#top");
  await expect(partner.getByRole("img", { name: "Spring banner" })).toBeVisible();
  await expect(partner.getByRole("link", { name: "Download image" })).toHaveAttribute(
    "href",
    /download=1$/,
  );

  // The image itself: the partner gets it (and a 304 with its ETag); signed out gets
  // the missing-id 404, ETag or not.
  const [imageRow] = await db
    .select({ id: programMaterials.id })
    .from(programMaterials)
    .where(eq(programMaterials.title, "Spring banner"));
  expect(imageRow).toBeTruthy();
  const imagePath = `/api/materials/${imageRow?.id ?? ""}`;
  const fetched = await partner.request.get(imagePath);
  expect(fetched.status()).toBe(200);
  expect(fetched.headers()["content-type"]).toBe("image/png");
  expect(fetched.headers()["cache-control"]).toBe("private, no-cache");
  const etag = fetched.headers()["etag"] ?? "";
  expect(etag).not.toBe("");
  const conditional = await partner.request.get(imagePath, {
    headers: { "if-none-match": etag },
  });
  expect(conditional.status()).toBe(304);
  const signedOut = await request.get(imagePath, { headers: { "if-none-match": etag } });
  expect(signedOut.status()).toBe(404);
  const missing = await request.get("/api/materials/mat_missing");
  expect(missing.status()).toBe(404);
  expect(await signedOut.text()).toBe(await missing.text());

  // Deleting says what happens: partners stop seeing it; posted copies stay.
  const captionCard = owner.locator("section", {
    has: owner.getByRole("heading", { name: "Spring caption" }),
  });
  await captionCard.getByRole("button", { name: "Delete material" }).click();
  await expect(owner.getByRole("heading", { name: "Delete Spring caption?" })).toBeVisible();
  await expect(
    owner.getByText(/Anything they already copied and posted elsewhere stays where it is/),
  ).toBeVisible();
  await owner.getByRole("button", { name: "Delete this material" }).click();
  await expect(owner.getByRole("heading", { name: "Spring caption" })).toHaveCount(0);

  // A closed program's links and codes are dead: no link material, and nothing to copy.
  await owner.getByRole("button", { name: "Add material" }).click();
  await owner.getByLabel("Title").fill("Code only");
  await owner.getByLabel("Text").fill("Use {code} at checkout");
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "Code only" })).toBeVisible();
  await db.update(programs).set({ status: "archived" }).where(eq(programs.id, program.id));
  await partner.goto("/portal/links");
  await expect(partner.getByText("Use {code} at checkout")).toBeVisible();
  await expect(partner.getByText(/Your link and code do not work/)).toBeVisible();
  await expect(partner.getByRole("button", { name: "Copy text" })).toHaveCount(0);
  await expect(partner.getByText("Pricing page")).toHaveCount(0);
});
