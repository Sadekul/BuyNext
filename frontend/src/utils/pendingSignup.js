/*
 * Phase 30 (R62): the password the customer chose at sign-up, kept for the confirmation screen only.
 * It lives in this variable (memory): never in localStorage, sessionStorage, cookies or the router's history
 * state (the browser keeps that across reloads). A page reload forgets it, and the confirmation screen then
 * asks for the password only if the server wants it.
 * The confirmation sends it with the code so the server can tell it is the same sign-up (docs/backend/PHASE30_CONTRACT.md).
 */
let pending = null

export function rememberSignupPassword(email, password) {
  pending = email && password ? { email: String(email).trim().toLowerCase(), password } : null
}

/** The password for this email, or undefined (another email, or nothing remembered). */
export function signupPasswordFor(email) {
  return pending && pending.email === String(email ?? '').trim().toLowerCase() ? pending.password : undefined
}

export function forgetSignupPassword() {
  pending = null
}
