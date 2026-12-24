/**
 * What a server function answers when the session is gone (expired, or signed out elsewhere).
 * The layouts check the session only on entering them, so a page's own server function is what
 * finds out; the error page then sends the visitor to sign in.
 */
export const SIGN_IN_REQUIRED = "Sign in required";

/**
 * What a server function that touches money or keys answers when the person has not proven who
 * they are for a while. `useAction` then asks them for a code and runs the action again.
 */
export const CONFIRM_REQUIRED = "Confirm it is you";
