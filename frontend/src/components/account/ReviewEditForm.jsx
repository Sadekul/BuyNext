import { useEffect, useId, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { LuClock } from 'react-icons/lu'
import { useTranslation } from 'react-i18next'
import Button from '../ui/Button'
import Modal from '../ui/Modal'
import ReviewFields from '../product/ReviewFields'
import ReviewPhotoField from '../product/ReviewPhotoField'
import { useAuth } from '../../hooks/useAuth'
import { useReviewPhotos } from '../../hooks/useReviewPhotos'
import { updateMyReview } from '../../services/accountService'
import { editWillWait, hasReviewErrors, reviewFormError, reviewPhotoErrors, validateReview } from '../../utils/reviewRules'
import '../product/ReviewForm.css'
import './ReviewEditForm.css'

/**
 * Phase 24: "Edit review" on a My reviews card (docs/backend/PHASE24_CONTRACT.md §2).
 *
 * The form takes the place of the review's text on its card, filled in with
 * today's stars, title and text: the same fields and browser checks as
 * "Write a review" (ReviewFields). While the store takes review photos and
 * the review has fewer than the most allowed, the phase 22 photo field adds
 * up to the photos left ("You can add 1 more photo.").
 *
 * Before saving, a note under the buttons says honestly when the edited
 * review will wait for a moderator: the store checks reviews first, photos
 * are being added, the review was not published, or it is still waiting with
 * photos. The server decides in the end; its answer goes to `onSaved(review)`.
 *
 * Cancel and Escape close the form (`onClose`); with unsaved changes they ask
 * "Discard your changes?" first, and "Keep editing" (or Escape) puts the focus
 * back where it was. Server errors show on their fields, anything else above
 * the buttons.
 */
function ReviewEditForm({ review, productName, photoSettings, requireApproval, onSaved, onClose }) {
  const { t } = useTranslation('account')
  const { t: tCatalog } = useTranslation('catalog')
  const { authorizedRequest } = useAuth()
  const id = useId()
  const formRef = useRef(null)
  const refocus = useRef(null)
  const original = { rating: review.rating ?? 0, title: review.title ?? '', comment: review.comment ?? '' }
  const [values, setValues] = useState(original)
  const [hasSubmitted, setHasSubmitted] = useState(false)
  const [discarding, setDiscarding] = useState(false)

  const photosLeft = Math.max(0, photoSettings.max - review.photos.length)
  const photosEnabled = photoSettings.enabled === true && photosLeft > 0
  const reviewPhotos = useReviewPhotos({
    max: photosLeft,
    maxMegabytes: photoSettings.maxMegabytes,
    tooMany: (count) => t('myReviews.photosTooManyLeft', { count }),
  })
  const newPhotos = photosEnabled ? reviewPhotos.photos : []

  const mutation = useMutation({
    mutationFn: (input) => authorizedRequest(() => updateMyReview(review.id, input)),
    onSuccess: (answer) => onSaved(answer?.review?.id === review.id ? answer.review : null),
  })

  // The form opens with the focus on the stars (the checked one), so keyboard users start where the form does.
  useEffect(() => {
    const form = formRef.current
    ;(form?.querySelector('input[type="radio"]:checked') ?? form?.querySelector('input[type="radio"]'))?.focus()
  }, [])

  // "Keep editing": the focus goes back to where it was once the question is gone.
  useEffect(() => {
    if (discarding || !refocus.current) return
    const element = refocus.current
    refocus.current = null
    if (element.isConnected) element.focus()
  }, [discarding])

  const changed =
    values.rating !== original.rating ||
    values.title.trim() !== original.title.trim() ||
    values.comment.trim() !== original.comment.trim() ||
    newPhotos.length > 0
  const willWait = editWillWait({ changed, requireApproval, addingPhotos: newPhotos.length, status: review.status, photoCount: review.photos.length })

  const errors = validateReview(values, tCatalog)
  const shown = (field) => (hasSubmitted && errors[field]) || mutation.error?.fieldErrors?.[field]?.[0] || undefined
  const formError = reviewFormError(mutation.error, tCatalog)
  const serverPhotoErrors = reviewPhotoErrors(mutation.error, tCatalog)
  const busy = mutation.isPending

  function handleSubmit(event) {
    event.preventDefault()
    setHasSubmitted(true)
    if (busy || hasReviewErrors(errors) || reviewPhotos.preparing) return
    mutation.mutate({ rating: values.rating, title: values.title.trim(), comment: values.comment.trim(), photos: newPhotos.map((photo) => photo.file) })
  }

  // Cancel or Escape: straight away when nothing changed, else ask first.
  function requestClose(from) {
    if (busy) return
    if (!changed) {
      onClose()
      return
    }
    refocus.current = from
    setDiscarding(true)
  }

  function handleKeyDown(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent?.isComposing) return
    event.preventDefault()
    requestClose(event.target)
  }

  // Closing the question any other way than "Discard" (Escape, ×, the backdrop) keeps the changes.
  function keepEditing() {
    if (discarding) setDiscarding(false)
  }

  function discard() {
    refocus.current = null
    setDiscarding(false)
    onClose()
  }

  // A new choice of photos replaces the server's answer about the old ones.
  function changePhotos(change) {
    if (serverPhotoErrors.length > 0) mutation.reset()
    change()
  }

  const noteId = `${id}-note`
  return (
    <>
      <form ref={formRef} className="review-edit" onSubmit={handleSubmit} onKeyDown={handleKeyDown} noValidate aria-label={t('myReviews.editReviewLabel', { product: productName })}>
        <ReviewFields id={id} values={values} onChange={(field, value) => setValues((current) => ({ ...current, [field]: value }))} errorFor={shown} productTitle={productName} />

        {photosEnabled && (
          <ReviewPhotoField
            id={id}
            photos={reviewPhotos.photos}
            onAdd={(files) => changePhotos(() => reviewPhotos.add(files))}
            onRemove={(key) => changePhotos(() => reviewPhotos.remove(key))}
            error={reviewPhotos.error}
            serverErrors={serverPhotoErrors}
            preparing={reviewPhotos.preparing}
            max={photosLeft}
            maxMegabytes={photoSettings.maxMegabytes}
            hint={t('myReviews.photosLeftHint', { count: photosLeft, size: photoSettings.maxMegabytes })}
          />
        )}

        {formError && (
          <p className="review-form__error" role="alert">
            {formError}
          </p>
        )}

        <div className="review-edit__buttons">
          <Button type="submit" disabled={busy || reviewPhotos.preparing} aria-describedby={willWait ? noteId : undefined}>
            {t(busy ? 'myReviews.saving' : 'myReviews.save')}
          </Button>
          <Button variant="outline" onClick={(event) => requestClose(event.currentTarget)} disabled={busy}>
            {t('myReviews.cancel')}
          </Button>
        </div>

        {willWait && (
          <p id={noteId} className="review-edit__note">
            <LuClock aria-hidden="true" />
            <span>{t('myReviews.pendingNote')}</span>
          </p>
        )}
      </form>

      <Modal
        isOpen={discarding}
        onClose={keepEditing}
        title={t('myReviews.discardTitle')}
        footer={
          <div className="my-reviews__dialog-actions">
            <Button variant="ghost" onClick={keepEditing}>
              {t('myReviews.keepEditing')}
            </Button>
            <Button className="my-reviews__confirm" onClick={discard}>
              {t('myReviews.discard')}
            </Button>
          </div>
        }
      >
        <p>{t('myReviews.discardText', { product: productName })}</p>
      </Modal>
    </>
  )
}

export default ReviewEditForm
