/*
 * Shared plumbing for BuyNest's server-side services (sign-in and admin):
 * JSON responses, cookies, request bodies, and calls to DummyJSON and to
 * BuyNest's Laravel API.
 * Web standard Request/Response only, so it runs on Node, Vercel, and Netlify.
 */

import { isIP } from 'node:net'
import { languageHeaders, serverMessage } from './i18n.js'

export const UPSTREAM = 'https://dummyjson.com'

export function json(body, status = 200, cookies = []) {
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  for (const cookie of cookies) headers.append('Set-Cookie', cookie)
  return new Response(JSON.stringify(body), { status, headers })
}

/** A cookie value, decoded; one that can't be decoded ("50%") is kept as it came (phase 28, R23: never throws). */
function cookieValue(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export function readCookies(request) {
  const cookies = {}
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index > 0) cookies[part.slice(0, index).trim()] = cookieValue(part.slice(index + 1).trim())
  }
  return cookies
}

export async function readBody(request) {
  try {
    const body = await request.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  } catch {
    return {}
  }
}

async function callJson(url, { method = 'GET', token, body, headers = {}, request }) {
  try {
    const response = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    })
    const data = await response.json().catch(() => ({}))
    return { status: response.status, data }
  } catch {
    return { status: 502, data: { message: serverMessage(request, 'unreachable') } }
  }
}

/** Calls DummyJSON. Resolves to { status, data }; network failures become a 502. */
export const upstream = (path, options = {}) => callJson(`${UPSTREAM}${path}`, options)

/**
 * The visitor's IP address, from the header that the host this service runs on
 * sets itself (phase 28, R12). Only that host's header counts: a header named
 * for another host is just text the browser sent, and could be faked to dodge
 * the per-visitor limits (gift card code guessing, sign-in tries).
 *   Vercel  (VERCEL set):  x-real-ip, else the first x-forwarded-for entry (Vercel writes both)
 *   Netlify (NETLIFY set, or the Netlify runtime's global): x-nf-client-connection-ip
 *   behind the demo tunnel (BUYNEST_BEHIND_TUNNEL set by demo.sh, phase 31, R40): cf-connecting-ip, which
 *                  Cloudflare writes with the real visitor's address (the connection itself is always
 *                  cloudflared on this computer). Never trusted unless that flag is set
 *   anywhere else: x-real-ip, which the dev and preview servers (vite.config.js) fill from the
 *                  connection after removing every address header the browser sent
 */
const onVercel = () => Boolean(process.env.VERCEL)
const onNetlify = () => Boolean(process.env.NETLIFY) || typeof globalThis.Netlify === 'object'
export const behindTunnel = () => process.env.BUYNEST_BEHIND_TUNNEL === '1'
export const isIp = (value) => isIP(value) !== 0
const firstAddress = (value) => value?.split(',')[0].trim() || null

export function clientIp(request) {
  const headers = request?.headers
  if (!headers) return null
  if (behindTunnel()) {
    const visitor = firstAddress(headers.get('cf-connecting-ip'))
    if (visitor && isIp(visitor)) return visitor
  }
  if (onVercel()) return firstAddress(headers.get('x-real-ip')) ?? firstAddress(headers.get('x-forwarded-for'))
  if (onNetlify()) return firstAddress(headers.get('x-nf-client-connection-ip'))
  return firstAddress(headers.get('x-real-ip'))
}

/**
 * Calls BuyNest's Laravel API (server to server). Resolves to { status, data }.
 * Every call carries the shared key (BUYNEST_BFF_KEY = the backend's
 * BFF_SHARED_KEY) when it is set: in production the API only answers calls
 * that carry it. With the key it also passes on the visitor's IP, so the
 * API's rate limits count each visitor separately instead of everyone
 * together. The key always comes from this server's environment, never from
 * a header the browser (or Stripe) sent.
 */
const laravelBase = () => (process.env.BUYNEST_LARAVEL_URL || 'http://127.0.0.1:8000').replace(/\/$/, '')
export function bffHeaders(request) {
  const key = process.env.BUYNEST_BFF_KEY
  if (!key) return {}
  const ip = clientIp(request)
  return { 'X-BuyNest-Bff': key, ...(ip && { 'X-Client-IP': ip }) }
}

// Phase 13: every call carries the shopper's language (server/i18n.js); admin calls stay English.
export function laravel(path, { request, language, ...options } = {}) {
  return callJson(`${laravelBase()}${path}`, { ...options, request, headers: { ...languageHeaders(request, path, language), ...bffHeaders(request) } })
}

/**
 * A GET to the Laravel API whose answer isn't JSON (the CSV exports, the sitemap).
 * Success → { status, contentType, disposition, stream }: the API's own body, handed on as it arrives
 * (phase 31, R28: a big export is never read into memory here; the 30-second limit applies to the
 * first byte, not to the whole file). With `asText: true` (the small sitemap) → { …, text }.
 * Failure → { status, data } (parsed JSON error) like laravel().
 */
export async function laravelFile(path, { token, request, asText = false } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  try {
    const response = await fetch(`${laravelBase()}${path}`, {
      headers: { Accept: 'text/csv, application/json', ...(token && { Authorization: `Bearer ${token}` }), ...languageHeaders(request, path), ...bffHeaders(request) },
      signal: controller.signal,
    })
    clearTimeout(timer) // the first byte (the headers) arrived in time
    const contentType = response.headers.get('content-type') ?? ''
    if (!response.ok || contentType.includes('application/json') || !response.body) {
      return { status: response.ok ? 502 : response.status, data: await response.json().catch(() => ({})) }
    }
    const file = { status: response.status, contentType, disposition: response.headers.get('content-disposition') }
    return asText ? { ...file, text: await response.text() } : { ...file, stream: response.body }
  } catch {
    clearTimeout(timer)
    return { status: 502, data: { message: serverMessage(request, 'unreachable') } }
  }
}

/** A CSV stream that starts with a UTF-8 byte-order mark (Excel reads Bangla names right); one that has it is left alone. */
export function withBom(stream) {
  const reader = stream.getReader()
  let started = false
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) {
        if (!started) controller.enqueue(new Uint8Array([0xef, 0xbb, 0xbf]))
        controller.close()
        return
      }
      if (!started) {
        started = true
        const has = value.length >= 3 && value[0] === 0xef && value[1] === 0xbb && value[2] === 0xbf
        if (!has) controller.enqueue(new Uint8Array([0xef, 0xbb, 0xbf]))
      }
      controller.enqueue(value)
    },
    cancel: (reason) => reader.cancel(reason),
  })
}

/**
 * A multipart/form-data request's Content-Type, if it is one with a sane
 * boundary (forwarded to the API unchanged, so it can find the parts).
 */
export function multipartType(request) {
  const type = request.headers.get('content-type') ?? ''
  return /^multipart\/form-data;\s*boundary=("?)[A-Za-z0-9'()+_,./:=?-][A-Za-z0-9'()+_,./:=? -]{0,69}\1$/i.test(type) ? type : null
}

/**
 * The request body as bytes, but never more than `maxBytes`: a larger
 * Content-Length is refused before reading, and a body without one stops
 * being read as soon as it passes the cap. Resolves to { bytes } or { tooLarge: true }.
 */
export async function readLimitedBody(request, maxBytes) {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) return { tooLarge: true }
  if (!request.body) return { bytes: new Uint8Array(0) }
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => {})
      return { tooLarge: true }
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes }
}

/**
 * Sends an already-read multipart body to the Laravel API as it came (same
 * Content-Type and boundary). Resolves to { status, data } like laravel().
 * Phase 24: `method` PATCH for an edited review with new photos (PHP reads a
 * multipart PATCH body through request_parse_body, so no method spoofing).
 */
export async function laravelMultipart(path, { token, request, contentType, bytes, method = 'POST', timeout = 60_000 }) {
  try {
    const response = await fetch(`${laravelBase()}${path}`, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': contentType, ...(token && { Authorization: `Bearer ${token}` }), ...languageHeaders(request, path), ...bffHeaders(request) },
      body: bytes,
      signal: AbortSignal.timeout(timeout),
    })
    return { status: response.status, data: await response.json().catch(() => ({})) }
  } catch {
    return { status: 502, data: { message: serverMessage(request, 'unreachable') } }
  }
}

/**
 * Sends a body to the Laravel API exactly as it came (the bytes are never
 * parsed or re-serialized), with only the listed extra headers. For the
 * Stripe webhook, whose signature covers the raw body. Resolves to
 * { status, data } like laravel(); network failures become a 502.
 */
export async function laravelRaw(path, { request, bytes, contentType, headers = {}, timeout = 15_000 }) {
  try {
    const response = await fetch(`${laravelBase()}${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': contentType, ...headers, ...languageHeaders(request, path), ...bffHeaders(request) },
      body: bytes,
      signal: AbortSignal.timeout(timeout),
    })
    return { status: response.status, data: await response.json().catch(() => ({})) }
  } catch {
    return { status: 502, data: { message: serverMessage(request, 'unreachable') } }
  }
}

/** Copies only the listed keys that exist: the allow-list pattern for anything sent to the browser. */
export function pick(source, keys) {
  return Object.fromEntries(keys.filter((key) => source?.[key] !== undefined).map((key) => [key, source[key]]))
}

/**
 * The profile fields the browser may see. DummyJSON's /auth/me also returns
 * the password, card, bank, SSN, IP, and device details: those never leave
 * the server.
 */
export function safeProfile(user) {
  return {
    ...pick(user, ['id', 'username', 'firstName', 'lastName', 'email', 'image', 'phone', 'role']),
    ...(user?.address && { address: pick(user.address, ['address', 'city', 'state', 'postalCode', 'country']) }),
  }
}

/**
 * Phase 9: a GET to the Laravel API whose answer is a file to download (the
 * customer's data export: JSON sent as an attachment). Unlike laravelFile(),
 * a JSON answer counts as the file when the API marks it as an attachment
 * (Content-Disposition), so errors (JSON without it) still come back as
 * { status, data }. Success → { status, contentType, disposition, bytes }.
 */
export async function laravelDownload(path, { token, request, maxBytes = 20 * 1024 * 1024 } = {}) {
  try {
    const response = await fetch(`${laravelBase()}${path}`, {
      headers: { Accept: 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...languageHeaders(request, path), ...bffHeaders(request) },
      signal: AbortSignal.timeout(60_000),
    })
    const disposition = response.headers.get('content-disposition') ?? ''
    if (!response.ok || !/^attachment\b/i.test(disposition)) {
      return { status: response.ok ? 502 : response.status, data: await response.json().catch(() => ({})) }
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > maxBytes) return { status: 502, data: { message: serverMessage(request, 'fileTooLarge') } }
    return { status: response.status, contentType: response.headers.get('content-type') ?? 'application/octet-stream', disposition, bytes }
  } catch {
    return { status: 502, data: { message: serverMessage(request, 'unreachable') } }
  }
}

/**
 * Phase 10: a GET to the Laravel API whose answer is a PDF (invoices). On
 * success the API's own body is handed on as a stream (never read into
 * memory here), with its type, size, and attachment name:
 * { status, stream, contentType, contentLength, disposition }. Anything that
 * isn't a PDF attachment (an error, which is JSON) → { status, data } like laravel().
 */
export async function laravelPdf(path, { token, request, headers = {}, method = 'GET', body } = {}) {
  try {
    const response = await fetch(`${laravelBase()}${path}`, {
      // Phase 14: a POST with a JSON body too (several orders' packing slips in one PDF).
      method,
      headers: {
        Accept: 'application/pdf, application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
        ...(token && { Authorization: `Bearer ${token}` }),
        ...languageHeaders(request, path),
        ...bffHeaders(request),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    })
    const contentType = response.headers.get('content-type') ?? ''
    if (!response.ok || !/^application\/pdf\b/i.test(contentType) || !response.body) {
      return { status: response.ok ? 502 : response.status, data: await response.json().catch(() => ({})) }
    }
    return {
      status: response.status,
      stream: response.body,
      contentType: 'application/pdf',
      contentLength: response.headers.get('content-length'),
      disposition: response.headers.get('content-disposition') ?? '',
    }
  } catch {
    return { status: 502, data: { message: serverMessage(request, 'unreachable') } }
  }
}

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']

/**
 * Phase 22: a GET to the Laravel API whose answer is a photo (a review's
 * photo for staff). Only JPEG, PNG and WebP answers count, and never more
 * than `maxBytes`: a larger Content-Length is refused before reading, and a
 * body without one stops being read as soon as it passes the cap.
 * Success → { status, contentType, bytes }; anything else → { status, data } like laravel().
 */
export async function laravelImage(path, { token, request, maxBytes = 10 * 1024 * 1024 } = {}) {
  try {
    const response = await fetch(`${laravelBase()}${path}`, {
      headers: { Accept: `${IMAGE_TYPES.join(', ')}, application/json`, ...(token && { Authorization: `Bearer ${token}` }), ...languageHeaders(request, path), ...bffHeaders(request) },
      signal: AbortSignal.timeout(30_000),
    })
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!response.ok || !IMAGE_TYPES.includes(contentType) || !response.body) {
      const data = contentType === 'application/json' ? await response.json().catch(() => ({})) : (await response.body?.cancel(), {})
      return { status: response.ok ? 502 : response.status, data }
    }
    const declared = Number(response.headers.get('content-length'))
    const tooLarge = () => ({ status: 502, data: { message: serverMessage(request, 'fileTooLarge') } })
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body.cancel()
      return tooLarge()
    }
    const reader = response.body.getReader()
    const chunks = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => {})
        return tooLarge()
      }
      chunks.push(value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { status: response.status, contentType, bytes }
  } catch {
    return { status: 502, data: { message: serverMessage(request, 'unreachable') } }
  }
}
