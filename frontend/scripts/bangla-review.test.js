// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collectRows, parseCsv, placeholders, planCorrections, toCsv, writePlan } from './bangla-review.mjs'

/*
 * The Bangla review script (README B29), on a small copy of the project's layout in a temporary folder:
 * the real files are never touched by these tests.
 */
let root

function write(path, data, indent = 2) {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), JSON.stringify(data, null, indent) + '\n')
}
const read = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'))

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bangla-review-'))
  write('frontend/src/locales/en/cart.json', { title: 'Your cart', items_other: '{{count}} items', signIn: '<signin>Sign in</signin> to save it.' })
  write('frontend/src/locales/bn/cart.json', { title: 'আপনার কার্ট', items_other: '{{count}}টি পণ্য', signIn: 'সেভ করতে <signin>সাইন ইন</signin> করুন।' })
  write('frontend/src/locales/en/account.json', { menu: { reviews: 'My reviews' } })
  write('frontend/src/locales/bn/account.json', { menu: { reviews: 'আমার রিভিউ' } })
  write('backend/lang/bn.json', { 'Add at most :max photos.': 'সর্বোচ্চ :maxটি ছবি যোগ করুন।', 'Review not found.': 'রিভিউটি পাওয়া যায়নি।' }, 4)
  write('backend/lang/mail/bn.json', { Subtotal: 'সাবটোটাল' }, 4)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the review spreadsheet', () => {
  it('lists every Bangla text with its English, by area', () => {
    const rows = collectRows(root)
    expect(rows).toHaveLength(7)
    expect(rows.find((row) => row.id === 'store/account.json|menu.reviews')).toMatchObject({ area: 'My account', english: 'My reviews', bangla: 'আমার রিভিউ' })
    expect(rows.find((row) => row.id === 'api|Review not found.')).toMatchObject({ area: 'Messages from the server', english: 'Review not found.' })
    expect(rows.find((row) => row.id === 'email|Subtotal')).toMatchObject({ area: 'Emails and PDF invoices', bangla: 'সাবটোটাল' })
  })

  it('round-trips through CSV with Bangla, commas, quotes and line breaks (and a mark so Excel reads Bangla)', () => {
    const rows = [{ id: 'store/cart.json|title', area: 'Cart', english: 'Say "hi", then\nleave', bangla: 'আপনার কার্ট', correction: '', note: '' }]
    const csv = toCsv(rows)
    expect(csv.startsWith('﻿')).toBe(true)
    expect(parseCsv(csv)).toEqual(rows)
  })

  it('reads a spreadsheet saved with semicolons (some countries) or tabs', () => {
    expect(parseCsv('id;area;english;bangla;correction;note\r\nstore/cart.json|title;Cart;Your cart;আপনার কার্ট;তোমার কার্ট;\r\n')[0]).toMatchObject({ correction: 'তোমার কার্ট' })
    expect(parseCsv('id\tcorrection\nstore/cart.json|title\tতোমার কার্ট\n')[0]).toEqual({ id: 'store/cart.json|title', correction: 'তোমার কার্ট' })
  })

  it('finds the parts a correction must keep', () => {
    expect(placeholders('{{ count, number }}টি <signin>পণ্য</signin> :max')).toEqual([':max', '</signin>', '<signin>', '{{count,number}}'].sort())
    expect(placeholders('সময় 10:30, https://example.com')).toEqual([])
  })
})

describe('applying corrections', () => {
  const row = (id, correction, bangla = '') => ({ id, correction, bangla })

  it('writes good corrections into the right files, nested keys included, keeping each file\'s indentation', () => {
    const plan = planCorrections([
      row('store/cart.json|title', 'তোমার কার্ট'),
      row('store/account.json|menu.reviews', 'আমার রিভিউগুলো'),
      row('api|Review not found.', 'রিভিউ খুঁজে পাওয়া যায়নি।'),
      row('store/cart.json|items_other', ''), // no correction: left alone
    ], root)
    expect(plan.refused).toEqual([])
    expect(plan.changes.map((change) => change.id)).toEqual(['store/cart.json|title', 'store/account.json|menu.reviews', 'api|Review not found.'])
    writePlan(plan)
    expect(read('frontend/src/locales/bn/cart.json')).toEqual({ title: 'তোমার কার্ট', items_other: '{{count}}টি পণ্য', signIn: 'সেভ করতে <signin>সাইন ইন</signin> করুন।' })
    expect(read('frontend/src/locales/bn/account.json').menu.reviews).toBe('আমার রিভিউগুলো')
    expect(readFileSync(join(root, 'backend/lang/bn.json'), 'utf8')).toContain('\n    "Review not found.": "রিভিউ খুঁজে পাওয়া যায়নি।"')
    expect(readFileSync(join(root, 'frontend/src/locales/bn/cart.json'), 'utf8')).toMatch(/^\{\n {2}"title"/)
  })

  it('refuses a correction that drops or changes a variable or a link tag, and writes nothing from it', () => {
    const plan = planCorrections([
      row('store/cart.json|items_other', 'অনেক পণ্য'), // {{count}} lost
      row('store/cart.json|signIn', 'সেভ করতে সাইন ইন করুন।'), // the link lost
      row('api|Add at most :max photos.', 'সর্বোচ্চ :countটি ছবি'), // a different variable
    ], root)
    expect(plan.changes).toEqual([])
    expect(plan.refused.map((refusal) => refusal.id)).toEqual(['store/cart.json|items_other', 'store/cart.json|signIn', 'api|Add at most :max photos.'])
    expect(plan.refused[0].reason).toContain('{{count}}')
    writePlan(plan)
    expect(read('frontend/src/locales/bn/cart.json').items_other).toBe('{{count}}টি পণ্য')
  })

  it('refuses unknown or removed texts, and reports corrections typed into the Bangla column', () => {
    const plan = planCorrections([
      row('store/cart.json|gone', 'কিছু'),
      row('nowhere|x', 'কিছু'),
      row('store/cart.json|title', '', 'তোমার কার্ট'), // typed over the Bangla column
    ], root)
    expect(plan.refused.map((refusal) => refusal.id)).toEqual(['store/cart.json|gone', 'nowhere|x'])
    expect(plan.wrongColumn).toEqual(['store/cart.json|title'])
    expect(plan.changes).toEqual([])
  })

  it('works on its own exported spreadsheet: export, type a correction, apply', () => {
    const rows = collectRows(root)
    rows.find((row) => row.id === 'email|Subtotal').correction = 'মোট (ডেলিভারি ছাড়া)'
    const plan = planCorrections(parseCsv(toCsv(rows)), root)
    expect(plan.changes).toEqual([{ id: 'email|Subtotal', from: 'সাবটোটাল', to: 'মোট (ডেলিভারি ছাড়া)' }])
    expect(plan.refused).toEqual([])
    expect(plan.wrongColumn).toEqual([])
  })
})
