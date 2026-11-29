import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LuSend } from 'react-icons/lu'
import { getDailySummary, getDailySummaryPreview, phase25Keys, sendDailySummaryTest, updateDailySummary } from '../api/phase25'
import { useAdminAuth } from '../auth/useAdminAuth'
import Field from '../components/Field'
import PageHeader from '../components/PageHeader'
import StatusBadge from '../components/StatusBadge'
import { Empty, ErrorState, Loading } from '../components/States'
import { formatCount, formatDateTime } from '../utils/format'
import { actionErrorMessage } from '../utils/permissions'
import { DAILY_EMAIL_MESSAGES, RUN_STATUS, dailyEmailErrors, dayMonth, dhakaTime, nextSendText, previewDateProblem } from '../utils/dailyEmail'
import { daysBefore, formatDay, todayIn } from '../utils/reportRange'

/**
 * Phase 25 §2: Reports → Daily email. Every morning, the staff the owner
 * chooses get one email with yesterday's figures (sales, money in, cash with
 * couriers, what needs attention). Off by default. Seeing the page, the
 * preview and "Send me a test" need reports.view; changing who gets it and
 * when needs settings.edit (read-only with a note otherwise).
 */
export default function DailyEmailPage() {
  const summary = useQuery({ queryKey: phase25Keys.summary, queryFn: ({ signal }) => getDailySummary({ signal }) })
  return (
    <>
      <title>Daily email | BuyNest Admin</title>
      <PageHeader
        title="Daily email"
        description="Every morning, one email with yesterday's figures: how the store sold, what money came in, the cash still with couriers, and what needs attention today."
      />
      {summary.isPending && <Loading label="Loading the daily email settings…" />}
      {summary.error && <ErrorState error={summary.error} onRetry={summary.refetch} />}
      {summary.data && (
        <div className="settings daily-email">
          <DailyEmailForm saved={summary.data} />
          <section className="panel settings__group" aria-labelledby="daily-email-next">
            <h2 id="daily-email-next" className="panel__title">
              Next email
            </h2>
            <p className="daily-email__next">{nextSendText(summary.data.nextSend, summary.data.timezone)}</p>
          </section>
          <PreviewPanel timezone={summary.data.timezone} />
          <RecentEmails runs={summary.data.recentRuns} />
        </div>
      )}
    </>
  )
}

const toForm = (saved) => {
  const eligible = new Set(saved.eligible.map((person) => person.id))
  return { enabled: saved.enabled, time: saved.time, recipientIds: saved.recipientIds.filter((id) => eligible.has(id)) }
}

function DailyEmailForm({ saved }) {
  const { can } = useAdminAuth()
  const editable = can('settings.edit')
  const queryClient = useQueryClient()
  const [form, setForm] = useState(() => toForm(saved))
  const [errors, setErrors] = useState({})
  const [notice, setNotice] = useState(null) // { tone: 'success' | 'error', text }
  const noticeRef = useRef(null)
  useEffect(() => {
    if (notice) noticeRef.current?.focus()
  }, [notice])

  // Chosen before, but no longer an active account with the reports permission: left out when saved.
  const eligibleIds = new Set(saved.eligible.map((person) => person.id))
  const dropped = saved.recipientIds.filter((id) => !eligibleIds.has(id)).length

  const update = (changes) => {
    setNotice(null)
    setForm((current) => ({ ...current, ...changes }))
  }
  const toggle = (id) => (event) => update({ recipientIds: event.target.checked ? [...form.recipientIds, id] : form.recipientIds.filter((other) => other !== id) })

  const save = useMutation({
    mutationFn: (values) => updateDailySummary(values),
    onSuccess: (data) => {
      setErrors({})
      queryClient.setQueryData(phase25Keys.summary, data)
      setForm(toForm(data))
      setNotice({ tone: 'success', text: 'Daily email settings saved.' })
    },
    onError: (error) => {
      setErrors(error.fieldErrors ?? {})
      setNotice({ tone: 'error', text: error.fieldErrors ? 'Please check the highlighted fields.' : actionErrorMessage(error) })
    },
  })

  function submit(event) {
    event.preventDefault()
    const found = dailyEmailErrors(form)
    setErrors(found)
    if (Object.keys(found).length > 0) return setNotice({ tone: 'error', text: 'Please check the highlighted fields.' })
    setNotice(null)
    save.mutate({ enabled: form.enabled, time: form.time, recipientIds: form.recipientIds })
  }

  const utc = saved.timezone === 'UTC'
  const recipientsError = errors.recipientIds?.[0]
  return (
    <form className="panel form settings__group" aria-labelledby="daily-email-settings" noValidate onSubmit={submit}>
      <h2 id="daily-email-settings" className="panel__title">
        Settings
      </h2>
      <div role={notice?.tone === 'error' ? 'alert' : 'status'}>
        {notice && (
          <p ref={noticeRef} tabIndex={-1} className={notice.tone === 'success' ? 'notice notice--success' : 'form-error'}>
            {notice.text}
          </p>
        )}
      </div>
      {!editable && <p className="muted page-note">Your role can see the daily email settings but not change them: that needs “Change store settings”.</p>}
      <fieldset disabled={!editable} className="form__fieldset">
        <div className="welcome-switch">
          <label className="checkbox">
            <input type="checkbox" checked={form.enabled} onChange={(event) => update({ enabled: event.target.checked })} aria-describedby="daily-email-state" />
            Send a daily summary email
          </label>
          <span id="daily-email-state">
            <StatusBadge tone={form.enabled ? 'success' : 'neutral'} label={form.enabled ? 'On' : 'Off: nothing is sent'} />
          </span>
        </div>
        {errors.enabled && <p className="field__error">{errors.enabled[0]}</p>}

        <Field label="Time" error={errors.time?.[0]} hint="24-hour clock, in the store time zone. The email has the figures for the day before.">
          {(a11y) => (
            <span className="daily-email__time">
              <input {...a11y} type="time" step="60" value={form.time} onChange={(event) => update({ time: event.target.value })} />
              <span className="daily-email__zone">{saved.timezone}</span>
            </span>
          )}
        </Field>
        {utc && (
          <div className="notice daily-email__utc">
            <p>
              Your store time zone is UTC: yesterday and this time follow UTC. Change it in {can('settings.view') ? <Link to="/settings">Settings → General</Link> : 'Settings → General'}.
            </p>
            {dhakaTime(form.time) && (
              <p className="muted">
                {form.time} UTC is {dhakaTime(form.time)} in Dhaka.
              </p>
            )}
          </div>
        )}

        <fieldset className="scope-list daily-email__people" aria-describedby={recipientsError ? 'daily-email-people-error' : undefined}>
          <legend>Send it to</legend>
          {saved.eligible.length === 0 ? (
            <p className="muted">No staff account can receive it yet: give someone the &lsquo;View and download reports&rsquo; permission in Roles.</p>
          ) : (
            saved.eligible.map((person) => (
              <label key={person.id} className="checkbox daily-email__person">
                <input type="checkbox" checked={form.recipientIds.includes(person.id)} onChange={toggle(person.id)} />
                <span>
                  {person.name || person.email} <span className="muted daily-email__email">{person.email}</span>
                </span>
              </label>
            ))
          )}
          {dropped > 0 && (
            <p className="field__hint">
              {dropped === 1 ? '1 account chosen before' : `${dropped} accounts chosen before`} can no longer receive it (switched off, or without the reports permission): left out when you save.
            </p>
          )}
          {recipientsError && (
            <span id="daily-email-people-error" className="field__error">
              {recipientsError}
            </span>
          )}
        </fieldset>
        <p className="field__hint">Only active staff accounts with the “View and download reports” permission can get it, checked again each morning.</p>
      </fieldset>
      {editable && (
        <div className="form__actions">
          <button type="submit" className="btn btn--primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}
    </form>
  )
}

/** The email for a day, as it would be sent, in an empty sandbox; "Send me a test" mails it to the signed-in admin. */
function PreviewPanel({ timezone }) {
  const today = todayIn(timezone)
  const [date, setDate] = useState(() => daysBefore(today, 1))
  const problem = previewDateProblem(date, today)
  const preview = useQuery({
    queryKey: phase25Keys.preview(date),
    queryFn: ({ signal }) => getDailySummaryPreview(date, { signal }),
    enabled: !problem,
  })
  const resultRef = useRef(null)
  const test = useMutation({
    mutationFn: () => sendDailySummaryTest(date),
    onSettled: () => requestAnimationFrame(() => resultRef.current?.focus()),
  })

  return (
    <section className="panel settings__group" aria-labelledby="daily-email-preview" aria-busy={preview.isFetching}>
      <h2 id="daily-email-preview" className="panel__title">
        Preview
      </h2>
      <div className="daily-email__preview-bar">
        <Field label="Figures for" error={problem ?? undefined}>
          {(a11y) => (
            <input
              {...a11y}
              type="date"
              min="2020-01-01"
              max={today}
              value={date}
              onChange={(event) => {
                test.reset()
                setDate(event.target.value)
              }}
            />
          )}
        </Field>
        <button type="button" className="btn btn--outline" disabled={test.isPending || Boolean(problem)} onClick={() => test.mutate()}>
          <LuSend aria-hidden="true" /> {test.isPending ? 'Sending…' : 'Send me a test'}
        </button>
      </div>
      <div role={test.error ? 'alert' : 'status'}>
        {test.data && (
          <p ref={resultRef} tabIndex={-1} className="notice notice--success">
            Sent to {test.data.sentTo ?? 'you'}.
          </p>
        )}
        {test.error && (
          <p ref={resultRef} tabIndex={-1} className="form-error">
            {test.error.fieldErrors?.date?.[0] ?? actionErrorMessage(test.error)}
          </p>
        )}
      </div>
      {!problem && preview.isPending && <Loading label="Building the preview…" />}
      {preview.error && (
        <p className="form-error" role="alert">
          {preview.error.fieldErrors?.date?.[0] ?? actionErrorMessage(preview.error)}
        </p>
      )}
      {!problem && preview.data && (
        <>
          <p className="email-preview__subject">
            <span className="muted">Subject: </span>
            <strong>{preview.data.subject}</strong>
          </p>
          {/* An empty sandbox: the server's rendered HTML can't run scripts, submit forms, or navigate this page. */}
          <iframe className="daily-email__frame" title={`Preview of the daily email for ${dayMonth(date)}`} sandbox="" srcDoc={preview.data.html} />
        </>
      )}
    </section>
  )
}

function RecentEmails({ runs }) {
  return (
    <section className="panel" aria-labelledby="daily-email-recent">
      <header className="panel__header">
        <h2 id="daily-email-recent">Recent emails</h2>
      </header>
      {runs.length === 0 ? (
        <Empty>No daily email sent yet.</Empty>
      ) : (
        <div className="table-wrap" role="region" aria-label="Recent daily emails" tabIndex={0}>
          <table className="table">
            <caption className="visually-hidden">The last scheduled daily emails, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Figures for</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Recipients
                </th>
                <th scope="col">Sent</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const status = RUN_STATUS[run.status] ?? { tone: 'neutral', label: 'Unknown' }
                return (
                  <tr key={run.reportDate}>
                    <th scope="row">{formatDay(run.reportDate)}</th>
                    <td>
                      <StatusBadge tone={status.tone} label={status.label} />
                    </td>
                    <td className="num">{formatCount(run.recipients)}</td>
                    <td>{run.sentAt ? formatDateTime(run.sentAt) : <span className="muted">—</span>}</td>
                    <td className="daily-email__details">
                      {run.status === 'failed' ? (
                        <span>{run.error ?? DAILY_EMAIL_MESSAGES.failedUnknown}</span>
                      ) : run.trigger === 'manual' ? (
                        'Sent again by hand'
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
