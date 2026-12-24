import { eq } from "drizzle-orm";
import { sessions } from "../../apps/app/src/server/db/schema/index";
import { authenticatorCode } from "../../apps/app/test/helpers/authenticator";
import { expect, test } from "../fixtures";
import { signInWithMagicLink } from "../support/auth";
import { seedFinishedSetup } from "../support/seed";

// Two-step verification, and confirming it is still the person before keys are touched. Each test
// starts from a fresh instance.

const OWNER = "owner@acme.example.com";

test("an owner turns two-step verification on, and the next sign-in asks for it", async ({
  browser,
  db,
  mail,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const owner = await signedIn(OWNER);
  await owner.goto("/admin/settings");
  await owner.getByRole("button", { name: "Set up" }).click();
  await expect(
    owner.getByRole("img", { name: "QR code for your authenticator app" }),
  ).toBeVisible();
  const key = await owner.getByText(/^[A-Z2-7]{32}$/).textContent();
  await owner.getByRole("textbox", { name: "Code" }).fill("12-34-56");
  await owner.getByRole("button", { name: "Turn on" }).click();
  await expect(owner.getByRole("alert")).toContainText("That code is wrong");
  await owner.getByRole("textbox", { name: "Code" }).fill(authenticatorCode(key ?? "", new Date()));
  await owner.getByRole("button", { name: "Turn on" }).click();
  await expect(owner.getByText("Save your recovery codes")).toBeVisible();
  const recoveryCode = await owner
    .getByRole("listitem")
    .filter({ hasText: /^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/ })
    .first()
    .textContent();
  await owner.getByRole("button", { name: "I saved them" }).click();
  await expect(owner.getByText("8 recovery codes left")).toBeVisible();

  // The email link alone opens nothing now.
  const context = await browser.newContext();
  const phone = await context.newPage();
  await signInWithMagicLink(phone, mail, OWNER, { lands: /\/confirm/ });
  await expect(phone.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
  await phone.goto("/admin/webhooks");
  await expect(phone).toHaveURL(/\/confirm\?next=%2Fadmin%2Fwebhooks/);
  expect((await phone.request.get("/api/auth/list-sessions")).status()).toBe(403);
  expect((await phone.request.get("/api/admin/commissions/csv")).status()).toBe(403);
  await phone.getByRole("textbox", { name: "Code" }).fill(recoveryCode ?? "");
  await phone.getByRole("button", { name: "Sign in" }).click();
  await expect(phone.getByRole("heading", { name: "Notifications & webhooks" })).toBeVisible();
  await context.close();
});

test("an old session is asked for an emailed code before it makes a key", async ({
  db,
  mail,
  ownerId,
  signedIn,
}) => {
  await seedFinishedSetup(db);
  const owner = await signedIn(OWNER);
  await db.update(sessions).set({ confirmedAt: null }).where(eq(sessions.userId, ownerId));
  await owner.goto("/admin/webhooks");
  await owner.getByLabel("URL").fill("https://hooks.example.com/rewards");

  // Closing the question leaves everything as it was.
  await owner.getByRole("button", { name: "Create", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "Confirm it is you" })).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(owner.getByText("https://hooks.example.com/rewards")).toHaveCount(0);

  const asked = new Date();
  await owner.getByRole("button", { name: "Create", exact: true }).click();
  const message = await mail.waitFor(OWNER, asked, /Your code/);
  await owner.getByRole("textbox", { name: "Code" }).fill(/\d{6}/.exec(message.Subject)?.[0] ?? "");
  await owner.getByRole("button", { name: "Confirm", exact: true }).click();
  // The action goes on by itself.
  await expect(owner.getByText("https://hooks.example.com/rewards")).toBeVisible();
});
