/**
 * What a server function answers when the session is gone (expired, or signed out elsewhere).
 * The layouts check the session only on entering them, so a page's own server function is what
 * finds out; the error page then sends the visitor to sign in.
 */
export const SIGN_IN_REQUIRED = "Sign in required";
