import { createHash } from 'node:crypto'
import { json } from './http.js'
import { serverMessage } from './i18n.js'

/*
 * Sign-in sessions, kept in cookies (see authBff.js for why):
 *   HttpOnly        → page JavaScript (including injected scripts) can't read them
 *   Secure          → HTTPS only (browsers treat http://localhost as secure)
 *   SameSite=Strict → never sent by requests that start on another website
 *   Path            → only sent to BuyNest's services
 * "Keep me signed in" adds Max-Age (7 days); otherwise they are session
 * cookies that end when the browser closes.
 *
 * Customers and admins have SEPARATE sessions (different cookie names), like
 * separate accounts: signing in on the storefront never signs anyone in to
 * the admin dashboard, and the other way round.
 *
 * One more cookie per session is readable by the page on purpose: it holds no
 * secret, only "a session exists" and whether it is remembered (value
 * `remember` or `session`), with the same lifetime as the session.
 */

export const CUSTOMER = {
  access: 'buynest_at',
  refresh: 'buynest_rt',
  remember: 'buynest_remember',
  marker: 'buynest_session',
  path: '/api',
  legacyPath: '/api/auth', // used before the admin service existed
}
export const ADMIN = {
  access: 'buynest_admin_at',
  refresh: 'buynest_admin_rt',
  remember: 'buynest_admin_remember',
  marker: 'buynest_admin_session',
  path: '/api/admin',
}
/** Customer cookie names (kept for older imports). */
export const COOKIES = { access: CUSTOMER.access, refresh: CUSTOMER.refresh, remember: CUSTOMER.remember }

export const SHORT_MINUTES = 60
export const REMEMBER_MINUTES = 7 * 24 * 60

function cookie(name, value, maxAgeSeconds, { path, httpOnly = true }) {
  const lifetime = maxAgeSeconds === undefined ? '' : `; Max-Age=${maxAgeSeconds}`
  return `${name}=${encodeURIComponent(value)}; Path=${path}${httpOnly ? '; HttpOnly' : ''}; Secure; SameSite=Strict${lifetime}`
}

const secretNames = (kind) => [kind.access, kind.refresh, kind.remember]
const markerCookie = (kind, value, maxAgeSeconds) => cookie(kind.marker, value, maxAgeSeconds, { path: '/', httpOnly: false })
// Expire copies left at an old path, so the browser never sends two sessions.
const legacyCleared = (kind) => (kind.legacyPath ? secretNames(kind).map((name) => cookie(name, '', 0, { path: kind.legacyPath })) : [])

/** The Set-Cookie headers for a new or renewed session. */
export function sessionCookies({ accessToken, refreshToken }, remember, kind = CUSTOMER) {
  const maxAge = remember ? REMEMBER_MINUTES * 60 : undefined
  return [
    cookie(kind.access, accessToken, maxAge, kind),
    cookie(kind.refresh, refreshToken, maxAge, kind),
    cookie(kind.remember, remember ? '1' : '0', maxAge, kind),
    markerCookie(kind, remember ? 'remember' : 'session', maxAge),
    ...legacyCleared(kind),
  ]
}

/** The Set-Cookie headers that end a session. */
export const clearedCookies = (kind = CUSTOMER) => [
  ...secretNames(kind).map((name) => cookie(name, '', 0, kind)),
  markerCookie(kind, '', 0),
  ...legacyCleared(kind),
]

// Phase 13: in the shopper's language when the request is given (server/i18n.js).
export const notSignedIn = (request) => json({ message: serverMessage(request, 'signIn') }, 401)

/*
 * Phase 31 (R37): two tabs renewing at the same moment.
 * Both send the same refresh cookie. The API swaps it for a new pair, so the slower request can be
 * refused ("invalid refresh token") although the browser already holds the new cookies from the first
 * answer. A refusal must then NOT delete the cookies, or it signs the first tab out too.
 * The rule: a refused renewal clears the cookies only when the refresh token it sent is NOT one this
 * service just swapped (within RENEWED_WINDOW_MS). A token that was just swapped means another request
 * already renewed the session, so the browser's jar is current. The memory is per running service
 * (a serverless host with several instances may not share it: the API's own 30-second grace covers that
 * case). Only a hash of the token is kept.
 */
const RENEWED_WINDOW_MS = 30_000
const recentlyRenewed = new Map()

const fingerprint = (token) => createHash('sha256').update(String(token)).digest('hex')

/** Call after a renewal succeeded with `refreshToken` (the one that was sent). */
export function noteRenewed(refreshToken) {
  const now = Date.now()
  for (const [key, until] of recentlyRenewed) if (until <= now) recentlyRenewed.delete(key)
  recentlyRenewed.set(fingerprint(refreshToken), now + RENEWED_WINDOW_MS)
}

/** True when `refreshToken` was swapped by a renewal a moment ago (so a refusal of it must keep the cookies). */
export const justRenewed = (refreshToken) => (recentlyRenewed.get(fingerprint(refreshToken)) ?? 0) > Date.now()

/** For tests: forget every remembered renewal. */
export const forgetRenewals = () => recentlyRenewed.clear()
