// Helpers for connecting the App Store and Google Play: where to create the credentials, what
// a downloaded key file is, and a Cloud Shell script for the Play service account.

/** App Store Connect → Users and Access → Integrations → App Store Connect API (Team Keys). */
export const APP_STORE_CONNECT_KEYS_URL =
  "https://appstoreconnect.apple.com/access/integrations/api";

export type AppleKeyFile = { type: "team" | "in_app_purchase"; keyId: string } | null;

/**
 * Apple names downloaded keys after their kind and Key ID: `AuthKey_<ID>.p8` for an App Store
 * Connect API (Team) key, the one the instance takes; `SubscriptionKey_<ID>.p8` for an In-App
 * Purchase key, which App Store Connect API refuses. Browsers may add " (1)" to a second download.
 */
export function parseAppleKeyFileName(name: string): AppleKeyFile {
  const match = name.trim().match(/^(AuthKey|SubscriptionKey)_([A-Z0-9]{10})(?:\s*\(\d+\))?\.p8$/i);
  if (!match?.[2]) return null;
  return {
    type: match[1]?.toLowerCase() === "authkey" ? "team" : "in_app_purchase",
    keyId: match[2].toUpperCase(),
  };
}

export const GOOGLE_CLOUD_SHELL_URL = "https://shell.cloud.google.com/?show=terminal";
export const GOOGLE_PLAY_API_LIBRARY_URL =
  "https://console.cloud.google.com/apis/library/androidpublisher.googleapis.com";
export const GOOGLE_SERVICE_ACCOUNTS_URL =
  "https://console.cloud.google.com/iam-admin/serviceaccounts";
export const PLAY_CONSOLE_URL = "https://play.google.com/console";

/**
 * Play Console's "Users and permissions" page for a developer account. Takes the account id (the
 * long number in any Play Console address) or a Play Console address that contains it; an
 * address keeps its `/u/<n>/`, the signed-in Google account it was opened with.
 */
export function playConsoleUsersUrl(input: string): string | null {
  const text = input.trim();
  const id = text.match(/(?:developers\/)?(\d{10,25})/)?.[1];
  if (!id) return null;
  const account = text.match(/\/u\/(\d+)\//)?.[1] ?? "0";
  return `${PLAY_CONSOLE_URL}/u/${account}/developers/${id}/users-and-permissions`;
}

/** Google service account ids: 6–30 lowercase letters, digits and hyphens, starting with a letter. */
export const DEFAULT_GOOGLE_SERVICE_ACCOUNT = "betterrewards-play";

/**
 * A script for Google Cloud Shell: in the chosen project, enables the Google Play Android
 * Developer API, creates the service account (once) and a JSON key, prints the key to paste
 * here, and deletes the key file from Cloud Shell. Play Console access is granted afterwards.
 */
export function googleServiceAccountScript(
  serviceAccount: string = DEFAULT_GOOGLE_SERVICE_ACCOUNT,
): string {
  return `# betterrewards: Google Play service account (run in Google Cloud Shell)
set -euo pipefail
PROJECT_ID="\${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null)}"
if [ -z "$PROJECT_ID" ]; then
  echo "Choose a project first: gcloud config set project YOUR_PROJECT_ID" >&2
  exit 1
fi
SA_NAME="${serviceAccount}"
SA_EMAIL="$SA_NAME@$PROJECT_ID.iam.gserviceaccount.com"
KEY_FILE="$HOME/$SA_NAME-key.json"
gcloud services enable androidpublisher.googleapis.com --project "$PROJECT_ID"
gcloud iam service-accounts describe "$SA_EMAIL" --project "$PROJECT_ID" >/dev/null 2>&1 ||
  gcloud iam service-accounts create "$SA_NAME" --project "$PROJECT_ID" \\
    --display-name "betterrewards (Google Play)"
if ! gcloud iam service-accounts keys create "$KEY_FILE" --iam-account "$SA_EMAIL"; then
  echo "Google refused to create a key. If your organization enforces the policy" >&2
  echo "iam.disableServiceAccountKeyCreation, an organization policy admin must allow keys" >&2
  echo "for project $PROJECT_ID, then run this again." >&2
  exit 1
fi
echo
echo "=== Service account (invite it in Play Console) ==="
echo "$SA_EMAIL"
echo
echo "=== JSON key (paste it into betterrewards) ==="
cat "$KEY_FILE"
rm -f "$KEY_FILE"
`;
}

/** The `client_email` of a pasted service account key, or null while it is not valid JSON. */
export function emailFromServiceAccountJson(json: string): string | null {
  if (!json.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== "object" || parsed === null || !("client_email" in parsed)) return null;
    return typeof parsed.client_email === "string" ? parsed.client_email : null;
  } catch {
    return null;
  }
}
