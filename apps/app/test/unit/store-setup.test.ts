import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  emailFromServiceAccountJson,
  googleServiceAccountScript,
  parseAppleKeyFileName,
  playConsoleUsersUrl,
} from "~/lib/store-setup";

describe("connecting the stores", () => {
  it("tells an App Store Connect Team key from an In-App Purchase key by its file name", () => {
    expect(parseAppleKeyFileName("AuthKey_ABC123DEF4.p8")).toEqual({
      type: "team",
      keyId: "ABC123DEF4",
    });
    expect(parseAppleKeyFileName("SubscriptionKey_XYZ987WVU6.p8")).toEqual({
      type: "in_app_purchase",
      keyId: "XYZ987WVU6",
    });
    // A second download, and a lowercase Key ID.
    expect(parseAppleKeyFileName("AuthKey_abc123def4 (1).p8")).toEqual({
      type: "team",
      keyId: "ABC123DEF4",
    });
    expect(parseAppleKeyFileName("my-key.p8")).toBeNull();
    expect(parseAppleKeyFileName("AuthKey_SHORT.p8")).toBeNull();
  });

  it("links to Play Console's users page from an address or a developer id", () => {
    const users =
      "https://play.google.com/console/u/0/developers/1234567890123456789/users-and-permissions";
    expect(playConsoleUsersUrl("1234567890123456789")).toBe(users);
    expect(
      playConsoleUsersUrl(
        "https://play.google.com/console/u/0/developers/1234567890123456789/app/4975/app-dashboard",
      ),
    ).toBe(users);
    // The Google account the address was opened with (/u/1/) is kept.
    expect(
      playConsoleUsersUrl(
        "https://play.google.com/console/u/1/developers/1234567890123456789/users-and-permissions/",
      ),
    ).toBe(users.replace("/u/0/", "/u/1/"));
    expect(playConsoleUsersUrl("")).toBeNull();
    expect(playConsoleUsersUrl("not an id")).toBeNull();
  });

  it("reads the service account's email from a pasted key", () => {
    expect(
      emailFromServiceAccountJson(
        '{"type":"service_account","client_email":"betterrewards-play@demo.iam.gserviceaccount.com"}',
      ),
    ).toBe("betterrewards-play@demo.iam.gserviceaccount.com");
    expect(emailFromServiceAccountJson('{"type":"service_account"')).toBeNull();
    expect(emailFromServiceAccountJson("")).toBeNull();
  });

  it("gives Cloud Shell a valid script that enables the API, creates the account and its key", () => {
    const script = googleServiceAccountScript();
    expect(spawnSync("bash", ["-n"], { input: script }).status).toBe(0);
    expect(script).toContain("gcloud services enable androidpublisher.googleapis.com");
    expect(script).toContain('gcloud iam service-accounts create "$SA_NAME"');
    expect(script).toContain('gcloud iam service-accounts keys create "$KEY_FILE"');
    expect(script).toContain('SA_NAME="betterrewards-play"');
    // The key is shown once and not left in Cloud Shell.
    expect(script).toContain('rm -f "$KEY_FILE"');
    expect(googleServiceAccountScript("acme-play")).toContain('SA_NAME="acme-play"');
  });
});
