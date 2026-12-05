import { describe, expect, it } from 'vitest'
import { actionErrorMessage, permissionLabel } from './permissions'

// Phase 31 (R50): bulk product actions let either permission in, so a refusal names both.
describe('a refusal that names two permissions', () => {
  it('puts both into words', () => {
    expect(permissionLabel('products.edit|products.delete')).toBe(`${permissionLabel('products.edit')} or ${permissionLabel('products.delete')}`)
    expect(permissionLabel('products.edit|products.delete')).not.toContain('|')
    expect(permissionLabel('products.edit')).not.toContain(' or ')
    expect(actionErrorMessage({ code: 'permission_denied', permission: 'products.edit|products.delete' })).toBe(
      "Your role doesn't allow this: Add and edit products or Delete products (products.edit|products.delete).",
    )
  })
})
