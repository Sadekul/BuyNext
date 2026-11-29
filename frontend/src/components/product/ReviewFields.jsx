import { LuStar } from 'react-icons/lu'
import { useTranslation } from 'react-i18next'
import FormField from '../forms/FormField'
import { cn } from '../../utils/classNames'
import { COMMENT_MAX, COMMENT_MIN, RATINGS, TITLE_MAX } from '../../utils/reviewRules'
import './ReviewFields.css'

/*
 * The fields every review form shares (phase 24): "Write a review" on the
 * product page (ReviewForm) and "Edit review" in My reviews (ReviewEditForm).
 * Their checks and the reading of the server's errors are in utils/reviewRules.js.
 */

/**
 * The stars (an accessible radio group), the optional title and the text
 * with its hint and character count. `values` = { rating, title, comment };
 * `onChange(field, value)`; `errorFor(field)` = the message to show, if any.
 * `id` (from useId) keeps every id unique when several forms are on a page.
 */
function ReviewFields({ id, values, onChange, errorFor, productTitle }) {
  const { t } = useTranslation('catalog')
  const ratingError = errorFor('rating')
  const commentError = errorFor('comment')
  const commentLength = values.comment.trim().length

  return (
    <>
      <fieldset className={cn('review-form__rating', ratingError && 'review-form__rating--invalid')} aria-describedby={ratingError ? `${id}-rating-error` : undefined}>
        <legend className="form-field__label">{t('reviewForm.yourRating')}</legend>
        <div className="review-form__stars">
          {RATINGS.map((rating) => (
            <span key={rating} className="review-form__star">
              <input
                type="radio"
                id={`${id}-rating-${rating}`}
                name={`${id}-rating`}
                value={rating}
                checked={values.rating === rating}
                onChange={() => onChange('rating', rating)}
                className="review-form__star-input"
              />
              <label htmlFor={`${id}-rating-${rating}`} className={cn('review-form__star-label', rating <= values.rating && 'review-form__star-label--on')}>
                <LuStar aria-hidden="true" />
                <span className="visually-hidden">{t('reviewForm.stars', { count: rating })}</span>
              </label>
            </span>
          ))}
        </div>
        {ratingError && (
          <p id={`${id}-rating-error`} className="form-field__error">
            {ratingError}
          </p>
        )}
      </fieldset>

      <FormField label={t('reviewForm.titleLabel')} name="title" value={values.title} onChange={(event) => onChange('title', event.target.value)} maxLength={TITLE_MAX} error={errorFor('title')} />

      <div className={cn('form-field', commentError && 'form-field--invalid')}>
        <label htmlFor={`${id}-comment`} className="form-field__label">
          {t('reviewForm.yourReview')}
        </label>
        <textarea
          id={`${id}-comment`}
          name="comment"
          className="form-field__input review-form__comment"
          rows={5}
          maxLength={COMMENT_MAX}
          value={values.comment}
          onChange={(event) => onChange('comment', event.target.value)}
          aria-invalid={commentError ? true : undefined}
          aria-describedby={[`${id}-comment-hint`, commentError && `${id}-comment-error`].filter(Boolean).join(' ')}
        />
        <p id={`${id}-comment-hint`} className="form-field__hint">
          {t('reviewForm.hint', { product: productTitle, min: COMMENT_MIN, max: COMMENT_MAX, length: commentLength })}
        </p>
        {commentError && (
          <p id={`${id}-comment-error`} className="form-field__error">
            {commentError}
          </p>
        )}
      </div>
    </>
  )
}

export default ReviewFields
