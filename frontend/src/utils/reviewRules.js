/*
 * The rules every review form shares (phase 24): "Write a review" on the
 * product page (ReviewForm) and "Edit review" in My reviews (ReviewEditForm)
 * use the same limits, the same browser checks, and the same reading of the
 * server's errors, so the two can't drift apart. `t` is the catalog namespace.
 */

export const RATINGS = [1, 2, 3, 4, 5]
export const TITLE_MAX = 120
export const COMMENT_MIN = 10
export const COMMENT_MAX = 2000
/** The fields this form shows a server error on (anything else is shown above the buttons). */
export const REVIEW_FIELDS = ['rating', 'title', 'comment']

/** The browser's checks: { rating, title, comment }, each a message or null. */
export function validateReview({ rating, title, comment }, t) {
  const length = comment.trim().length
  return {
    rating: rating ? null : t('reviewForm.ratingRequired', { min: 1, max: 5 }),
    title: title.trim().length > TITLE_MAX ? t('reviewForm.titleTooLong', { max: TITLE_MAX }) : null,
    comment:
      length < COMMENT_MIN
        ? t('reviewForm.commentShort', { min: COMMENT_MIN })
        : length > COMMENT_MAX
          ? t('reviewForm.commentLong', { max: COMMENT_MAX })
          : null,
  }
}

export const hasReviewErrors = (errors) => Boolean(errors.rating || errors.title || errors.comment)

// Phase 22: the server's photo errors (`photos`, `photos.0` … `photos.2`), numbered for the shopper.
const PHOTO_ERROR = /^photos(?:\.(\d+))?$/
export function reviewPhotoErrors(error, t) {
  return Object.entries(error?.fieldErrors ?? {}).flatMap(([field, messages]) => {
    const match = PHOTO_ERROR.exec(field)
    const message = Array.isArray(messages) ? messages[0] : messages
    if (!match || typeof message !== 'string') return []
    return [match[1] === undefined ? message : t('reviewForm.photoError', { number: Number(match[1]) + 1, message })]
  })
}

/** The server's answer when it is about none of the form's fields (network, rate limit, an unknown field), else null. */
export function reviewFormError(error, t) {
  if (!error) return null
  if (REVIEW_FIELDS.some((field) => error.fieldErrors?.[field])) return null
  if (reviewPhotoErrors(error, t).length > 0) return null
  return error.message
}

/**
 * Phase 24: will an edit wait for a moderator? The same rule as the server:
 * only when something changed, and then when (a) the store checks reviews
 * first, (b) photos are being added, (c) the review was not published, or
 * (d) it is still waiting with photos the shop hasn't checked yet.
 */
export function editWillWait({ changed, requireApproval, addingPhotos, status, photoCount }) {
  if (!changed) return false
  return requireApproval === true || addingPhotos > 0 || status === 'rejected' || (status === 'pending' && photoCount > 0)
}
