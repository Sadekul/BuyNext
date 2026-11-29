#!/usr/bin/env node
/*
 * The Bangla wording review (README B29).
 *
 * Every Bangla text BuyNest shows lives in a few JSON files. This script puts them all in ONE spreadsheet
 * (CSV) next to their English, so the owner can read them in Excel, LibreOffice or Google Sheets and type
 * corrections, and then copies the corrections back into the right files, checking each one first.
 *
 *   node frontend/scripts/bangla-review.mjs export            → docs/bangla-review/bangla-review.csv
 *   node frontend/scripts/bangla-review.mjs apply --dry-run   → shows what would change, writes nothing
 *   node frontend/scripts/bangla-review.mjs apply             → writes the corrections into the files
 *   (apply reads docs/bangla-review/bangla-review.csv, or the file named after "apply")
 *
 * The files (each a "source"):
 *   store/<name>.json   frontend/src/locales/bn/<name>.json   the storefront's screens (English: locales/en/<name>.json)
 *   api                 backend/lang/bn.json                  messages from the server (the key is the English text)
 *   email               backend/lang/mail/bn.json             emails and PDF invoices (the key is the English text)
 *
 * Safety rules on apply (a row is refused, with the reason, and nothing from it is written):
 *   - the row's id must still exist;
 *   - the correction must keep exactly the same variables and tags as the current Bangla: {{name}}, {{count, number}},
 *     :count (server messages), <signin>…</signin> (a link inside a sentence). Without them the store would show
 *     "{{name}}" or lose a link;
 *   - a correction can't be empty.
 * Rows whose Bangla column was changed instead of the correction column are reported (not applied), so a correction
 * typed in the wrong column isn't silently lost.
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const DEFAULT_CSV = join(ROOT, 'docs', 'bangla-review', 'bangla-review.csv')
const COLUMNS = ['id', 'area', 'english', 'bangla', 'correction', 'note']

/** Friendly area names for the spreadsheet (the storefront files are named after the screens they serve). */
const AREAS = {
  common: 'Everywhere (header, footer, buttons)',
  auth: 'Sign in and sign up',
  catalog: 'Products, search and reviews',
  cart: 'Cart',
  checkout: 'Checkout',
  orders: 'Orders, returns and invoices',
  account: 'My account',
  marketing: 'Home page, newsletter and offers',
  errors: 'Error pages',
  validation: 'Form messages (store)',
  content: 'Store content',
}

/** The sources: where each Bangla file is and how its English is found. */
export function sources(root = ROOT) {
  const store = join(root, 'frontend', 'src', 'locales')
  const list = readdirSync(join(store, 'bn'))
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      const base = name.replace(/\.json$/, '')
      return { source: `store/${name}`, area: AREAS[base] ?? `Store: ${base}`, bn: join(store, 'bn', name), en: join(store, 'en', name) }
    })
  list.push({ source: 'api', area: 'Messages from the server', bn: join(root, 'backend', 'lang', 'bn.json'), en: null })
  list.push({ source: 'email', area: 'Emails and PDF invoices', bn: join(root, 'backend', 'lang', 'mail', 'bn.json'), en: null })
  return list
}

/** { "a.b.c": text } from nested objects (the storefront files nest their keys). */
export function flatten(value, prefix = '', out = {}) {
  for (const [key, inner] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (inner && typeof inner === 'object') flatten(inner, path, out)
    else out[path] = inner
  }
  return out
}

/** The variables and tags a text must keep, sorted: {{name}}, :count, <signin>, </signin>. */
export function placeholders(text) {
  const found = [
    ...String(text).matchAll(/\{\{\s*[^}]+?\s*\}\}/g),
    ...String(text).matchAll(/(?<![\w:]):[a-z_]+/gi),
    ...String(text).matchAll(/<\/?[a-z0-9][\w-]*\s*\/?>/gi),
  ].map((match) => match[0].replace(/\s+/g, ''))
  return found.sort()
}

/** The rows of the review: one per Bangla text. */
export function collectRows(root = ROOT) {
  const rows = []
  for (const { source, area, bn, en } of sources(root)) {
    if (!existsSync(bn)) continue
    const bangla = flatten(JSON.parse(readFileSync(bn, 'utf8')))
    const english = en && existsSync(en) ? flatten(JSON.parse(readFileSync(en, 'utf8'))) : null
    for (const [key, text] of Object.entries(bangla)) {
      rows.push({ id: `${source}|${key}`, area, english: english ? (english[key] ?? '') : key, bangla: text, correction: '', note: '' })
    }
  }
  return rows
}

// ---- CSV (spreadsheet) files ----

const cell = (value) => {
  const text = String(value ?? '')
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** CSV text with a byte-order mark, so Excel opens the Bangla correctly (phase 21 learned this for report downloads). */
export function toCsv(rows) {
  return '﻿' + [COLUMNS.join(','), ...rows.map((row) => COLUMNS.map((column) => cell(row[column])).join(','))].join('\r\n') + '\r\n'
}

/** Rows from CSV text. Accepts commas, semicolons or tabs (spreadsheets in some countries save with ";"), quotes, line breaks in cells. */
export function parseCsv(text) {
  const source = text.replace(/^﻿/, '')
  const firstLine = source.slice(0, source.search(/\r?\n/) === -1 ? undefined : source.search(/\r?\n/))
  const delimiter = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0]
  const records = []
  let record = []
  let field = ''
  let quoted = false
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"'
        index++
      } else if (char === '"') quoted = false
      else field += char
    } else if (char === '"' && field === '') quoted = true
    else if (char === delimiter) {
      record.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index++
      record.push(field)
      if (record.some((value) => value !== '')) records.push(record)
      record = []
      field = ''
    } else field += char
  }
  if (field !== '' || record.length > 0) {
    record.push(field)
    if (record.some((value) => value !== '')) records.push(record)
  }
  const [header = [], ...body] = records
  const names = header.map((name) => name.trim().toLowerCase())
  return body.map((values) => Object.fromEntries(names.map((name, index) => [name, values[index] ?? ''])))
}

// ---- Apply ----

/** Sets "a.b.c" inside nested objects; false when the path isn't there. */
function setPath(object, path, value, nested) {
  if (!nested) {
    if (!(path in object)) return false
    object[path] = value
    return true
  }
  const parts = path.split('.')
  let target = object
  for (const part of parts.slice(0, -1)) {
    if (!target || typeof target[part] !== 'object') return false
    target = target[part]
  }
  const last = parts.at(-1)
  if (!(last in target)) return false
  target[last] = value
  return true
}

/**
 * Checks the reviewed rows against today's files: { changes: [{ id, from, to }], refused: [{ id, reason }],
 * wrongColumn: [id], files: Map(file → updated object) }. Writes nothing.
 */
export function planCorrections(rows, root = ROOT) {
  const bySource = new Map(sources(root).map((source) => [source.source, source]))
  const loaded = new Map()
  const load = (file) => {
    if (!loaded.has(file)) {
      const text = readFileSync(file, 'utf8')
      loaded.set(file, { data: JSON.parse(text), indent: text.match(/^\{\r?\n( +)/)?.[1]?.length ?? 2 })
    }
    return loaded.get(file)
  }
  const changes = []
  const refused = []
  const wrongColumn = []
  const touched = new Set()
  for (const row of rows) {
    const id = (row.id ?? '').trim()
    if (!id) continue
    const split = id.indexOf('|')
    const source = bySource.get(split === -1 ? id : id.slice(0, split))
    const key = split === -1 ? '' : id.slice(split + 1)
    const correction = (row.correction ?? '').trim()
    if (!source || !key) {
      if (correction) refused.push({ id, reason: 'unknown id (the row may be from an older spreadsheet)' })
      continue
    }
    const file = load(source.bn)
    const nested = source.source.startsWith('store/')
    const current = flatten(file.data)[key]
    if (current === undefined) {
      if (correction) refused.push({ id, reason: 'this text no longer exists' })
      continue
    }
    if (!correction) {
      if ((row.bangla ?? '').trim() && (row.bangla ?? '').trim() !== String(current).trim()) wrongColumn.push(id)
      continue
    }
    if (correction === current) continue
    const need = placeholders(current).join(' ')
    const got = placeholders(correction).join(' ')
    if (need !== got) {
      refused.push({ id, reason: `the correction must keep exactly these parts: ${need || '(none)'}; it has: ${got || '(none)'}` })
      continue
    }
    setPath(file.data, key, correction, nested)
    touched.add(source.bn)
    changes.push({ id, from: current, to: correction })
  }
  const files = new Map([...touched].map((path) => [path, loaded.get(path)]))
  return { changes, refused, wrongColumn, files }
}

/** Writes the planned files (same indentation as before, a final newline). */
export function writePlan(plan) {
  for (const [path, { data, indent }] of plan.files) writeFileSync(path, JSON.stringify(data, null, indent) + '\n')
}

// ---- Command line ----

function main(argv) {
  const [command, ...rest] = argv
  if (command === 'export') {
    const rows = collectRows()
    mkdirSync(dirname(DEFAULT_CSV), { recursive: true })
    writeFileSync(DEFAULT_CSV, toCsv(rows))
    const areas = [...new Set(rows.map((row) => row.area))]
    console.log(`Wrote ${rows.length} texts in ${areas.length} areas to ${DEFAULT_CSV.replace(ROOT + '/', '')}`)
    return 0
  }
  if (command === 'apply') {
    const dryRun = rest.includes('--dry-run')
    const file = rest.find((arg) => !arg.startsWith('--')) ?? DEFAULT_CSV
    const plan = planCorrections(parseCsv(readFileSync(file, 'utf8')))
    for (const change of plan.changes) console.log(`${dryRun ? 'Would change' : 'Changed'}  ${change.id}\n    ${change.from}\n  → ${change.to}`)
    for (const refusal of plan.refused) console.log(`REFUSED  ${refusal.id}: ${refusal.reason}`)
    for (const id of plan.wrongColumn) console.log(`CHECK    ${id}: the "bangla" column was changed; type corrections in the "correction" column`)
    if (!dryRun) writePlan(plan)
    console.log(`\n${plan.changes.length} ${dryRun ? 'would change' : 'changed'}, ${plan.refused.length} refused, ${plan.wrongColumn.length} typed in the wrong column.`)
    return plan.refused.length > 0 ? 1 : 0
  }
  console.log('Usage: node frontend/scripts/bangla-review.mjs export | apply [file.csv] [--dry-run]')
  return 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
