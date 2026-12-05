// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

// Phase 31 (R29): the fonts come from the store itself (@fontsource packages bundled by the build), so a slow
// or blocked fonts.googleapis.com can never leave the page blank.
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const require = createRequire(import.meta.url)

describe('R29: no outside font request', () => {
  it.each(['../index.html', '../../admin/index.html'])('%s does not load Google Fonts', (path) => {
    const html = read(path)
    expect(html).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/)
    expect(html).not.toMatch(/rel="stylesheet"/)
  })

  it('the storefront imports the weights it uses (Public Sans 400-800, Noto Sans Bengali 400-700)', () => {
    const main = read('./main.jsx')
    const imports = [...main.matchAll(/import '(@fontsource\/[^']+)'/g)].map((match) => match[1])
    const expected = [
      ...[400, 500, 600, 700, 800].map((weight) => `@fontsource/public-sans/latin-${weight}.css`),
      ...[400, 500, 600, 700].map((weight) => `@fontsource/noto-sans-bengali/bengali-${weight}.css`),
    ]
    expect(imports.sort()).toEqual(expected.sort())
    for (const file of imports) expect(existsSync(require.resolve(file))).toBe(true)
  })
})
