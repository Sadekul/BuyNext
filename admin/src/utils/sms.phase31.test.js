import { describe, expect, it } from 'vitest'
import { SMS_STATUSES, retryResult, smsStatus } from './sms'

// Phase 31 (R68): a retry claims the text first ("sending"); a text no longer needed is "skipped", with its reason.
describe('SMS statuses sending and skipped', () => {
  it('have words, and the log filter offers them', () => {
    expect(smsStatus('sending').label).toBe('Sending')
    expect(smsStatus('skipped').label).toBe('Skipped')
    expect(Object.keys(SMS_STATUSES)).toEqual(['queued', 'sent', 'failed', 'sending', 'skipped'])
  })

  it('a retry that was skipped says it was not sent, and why', () => {
    expect(retryResult({ status: 'skipped', to: '+8801712345678', error: 'Skipped: the order was cancelled.' })).toEqual({
      tone: 'success',
      text: 'Text to +8801712345678 not sent. Skipped: the order was cancelled.',
    })
    expect(retryResult({ status: 'sent', to: '+8801712345678' }).text).toBe('Text sent again to +8801712345678.')
  })
})
