import { api } from './client'

/*
 * Phase 25 (docs/backend/PHASE25_CONTRACT.md §2), BuyNest's backend only: the
 * daily sales email (server/adminPhase25Api.js in the frontend project).
 * reports.view to see the settings, preview the email and send a test to
 * yourself; settings.edit to change who gets it and when.
 */

export const phase25Keys = {
  summary: ['daily-summary'],
  preview: (date) => ['daily-summary', 'preview', date],
}

/**
 * → { enabled, time ("08:00"), timezone, recipientIds, eligible: [{ id, name, email }],
 *     recentRuns: [{ reportDate, status: sending|sent|failed, recipients, trigger, error, sentAt }],
 *     nextSend: { reportDate, at } | null }.
 */
export const getDailySummary = ({ signal } = {}) => api.get('/api/admin/daily-summary', { signal })
/** { enabled, time, recipientIds } → the same answer as getDailySummary; 422 with fieldErrors (recipientIds, time). */
export const updateDailySummary = (values) => api.put('/api/admin/daily-summary', values)
/** The email for a day (default: yesterday in the store time zone) → { subject, html }. */
export const getDailySummaryPreview = (date, { signal } = {}) => api.get('/api/admin/daily-summary/preview', { params: { date }, signal })
/** Sends that preview to the signed-in admin's own email → { sentTo }; 429 after 5 an hour. */
export const sendDailySummaryTest = (date) => api.post('/api/admin/daily-summary/test', date ? { date } : {})
