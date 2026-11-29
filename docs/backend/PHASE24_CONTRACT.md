# Phase 24 contract: customers edit their reviews

**Status: built (2026-11-29).** The owner chose "Edit reviews" from the next-step options. Q1–Q4 are built with the proposed answers, and the owner can change any of them.

Changes made while building:
- **A fourth reason to wait for approval:** a review still waiting with photos staff haven't checked stays waiting, so an edit can't publish unchecked photos.
- **The approval setting is public:** the store info names `reviews_require_approval`, so the form can say "will be checked" before the customer saves.
- **An empty PATCH** answers with `errors.review`.
- **The data export** also carries `edited_at`.
- **Create and edit share `App\Services\ReviewWriter`.**

See [SQA_REPORT.md](../SQA_REPORT.md) "Phase 24".

Phase 23 let customers see and delete their reviews, but changing one meant deleting it and writing it again. This phase adds **Edit review** on My account → My reviews: the stars, the title, the text, and adding photos. Removing a photo already works (phase 23).

## Decisions for the owner (proposed; building with these)

| # | Question | Proposed |
|---|---|---|
| Q1 | Does an edited review wait for approval again? | **It follows the same rule as a new review.** It waits when Settings → Catalog says new reviews wait for approval, or when the edit adds photos. Otherwise it is published at once. An unchanged save changes nothing |
| Q2 | Can a "Not published" (rejected) review be edited? | **Yes.** After the edit it waits for approval again: a second chance without losing the review |
| Q3 | Do shoppers see that a review was edited? | **Yes, honestly:** "Edited 29 Nov 2026" next to the date, on the product page and in My reviews. Staff see an "Edited" badge in Catalog → Reviews |
| Q4 | Reward points | **Unchanged.** Editing never earns or removes points (the review bonus is still once per customer and product) |

## Ground rules (every builder)

- Only BuyNest's own API (REAL_SHOP / Laravel mode). The demo mode is unchanged.
- **Only the author** can edit. Another customer's review answers **404**, as in phase 23.
- **Nothing is lost on a failed edit.** Validation and photo cleaning happen before anything is written, all in one transaction. Files written in a failed transaction are deleted.
- **Photos follow phase 22:**
  - at most 3 per review **in total** (existing plus new);
  - the same type, size and cleaning rules;
  - adding photos needs the photo setting on (`photos_disabled` otherwise).
- **Honest store data:** the product's rating and review count follow approved reviews only (`Reviews::refresh` whenever an approved review leaves or enters "approved", or its stars change while approved).
- No real outside calls. The usual safety rules:
  - never read or edit `.env` / `.env.local`;
  - agents run no state-changing git commands;
  - no 0-byte files;
  - never change or delete the demo accounts (Ava, Ben, admin);
  - never turn on two-step sign-in.
- Use `export PATH="/var/www/Buynest/.tools/bin:$PATH"` and `env -u AI_AGENT` for artisan. On the shared dev database run only forward `migrate`.
- Only the lead runs browser suites.
- Storefront texts are in English and Bangla (`docs/I18N.md`). The admin is English only.

## 1. Backend (Laravel)

### Migration `2026_11_29_000300_add_review_edited_at`

- `reviews.edited_at` (timestamp, nullable, after `updated_at`). `null` means never edited by its author.
- `updated_at` already moves on moderation, so it can't be used for this.

### `PATCH /api/v1/me/reviews/{id}`

- Customer token, `throttle:reviews`. Accepts JSON or multipart.
- Fields, all optional (at least one must be sent):
  - `rating` 1–5;
  - `title` (nullable, ≤ 120, plain text);
  - `comment` (10–2000, plain text);
  - `photos[]` (new photos to **add**).
- The same validation messages and HTML stripping as `POST products/{id}/reviews`. Move the shared rules and photo handling into one place (for example `App\Services\ReviewWriter` or a form request plus `ReviewPhotos::store()`) so the two can't drift apart.
- **Photos:**
  - existing (any status, hidden ones included) + new must be ≤ 3, else 422 `photos`: "A review can have at most 3 photos; this one has 2, so you can add 1 more.";
  - the setting off → 422 `photos_disabled`, the same answer as on create.
- **What counts as a change:**
  - a different rating, title or comment, or at least one new photo;
  - **no change → 200 with the review as it is**: no `edited_at`, no status change, no audit.
- **On a change:**
  - `edited_at = now()`;
  - the status becomes `pending` when `reviews_require_approval` is on, or photos were added, or the review was `rejected`; otherwise it becomes (or stays) `approved`;
  - product stats are refreshed when needed;
  - audit `review.edited_by_customer`, e.g. "Review #41 on product SKU edited by its author.", with `changes.before` / `changes.after` = `{ rating, title, comment, status, photos (count) }` and `before.customer_email`;
  - `verified_purchase` is recomputed as on create.
- **Answer:** 200 `{ data: my-review item }`, the phase 23 shape plus `edited_at` (ISO or null).
- 404 when not the author's; 422 for validation.

### `edited_at` in every review shape

- `ProductResource::publicReview`, the my-review item and `Admin\ReviewController::item` gain `edited_at`.
- The admin list gains the filter `edited=1` (reviews edited by their author).

### Tests: `tests/Feature/EditReviewTest.php`

- **Edit text and stars:**
  - approval required → pending, `edited_at` set, audited, product stats refreshed (an approved 5-star becomes pending, so the rating no longer counts it);
  - approval off → stays approved and the stats follow the new stars.
- **Unchanged save:** 200, nothing changes, no audit.
- **Rejected review edited:** pending.
- **Adding photos:**
  - pending even with approval off;
  - the total-3 rule (2 existing + 2 new → 422, nothing stored);
  - the setting off → `photos_disabled`;
  - a bad file → 422 and nothing changed (text included: all or nothing).
- **Another customer:** 404.
- **Bonus:** the review bonus isn't given again after an edit and re-approval.
- **`edited_at` appears** in the public, my-review and admin shapes. The `edited=1` filter works.
- **Validation:** an empty PATCH → 422; the HTML is stripped.

## 2. Storefront and its sign-in service (BFF)

### BFF

- `PATCH /api/shop/me/reviews/:id`. JSON goes through as `{ rating?, title?, comment? }` (the same caps as create). Multipart is passed through unparsed with the phase 22 16 MB cap. The answer is `{ review }`.
- The review mappings gain `editedAt` (an ISO string or null) for my reviews (`fromMyReview`) and public reviews (`fromReview`).
- Proxy tests: `server/api.phase24.test.js`.

### My reviews: the "Edit review" button on every card

- **The button:** accessible name "Edit your review of {product}".
- **The form:** replaces the card's text in place (no new page). It holds:
  - the star radio group, the title and the text, filled in with today's values;
  - when the photo setting is on and the review has fewer than 3 photos, the phase 22 photo field limited to the photos left ("You can add 1 more photo.");
  - buttons "Save changes" and "Cancel".
- **Reuse:** the fields and checks of `ReviewForm` / `ReviewPhotoField` (extract shared parts rather than copying them).
- **Before saving:** the same browser checks as on create. A note under the buttons says what will happen:
  - "Your edited review will be checked before it shows in the store again." when the result will be pending (approval required, photos added, or the review was not published);
  - nothing extra otherwise.
- **After saving:**
  - polite status "Your changes were saved." plus, when the answer is pending, "It will show in the store again after approval.";
  - the card shows the new text and status badge, and "Edited {date}";
  - focus returns to the card's heading;
  - the product's detail query and the my-reviews queries are invalidated.
- **Cancel or Escape:** closes the form without saving and returns focus to the Edit button. With unsaved changes, it asks first: "Discard your changes?", with buttons "Discard" / "Keep editing".
- **Server errors:** shown on their fields (`photos`, `photos.N`, `comment`…); anything else above the buttons.

### "Edited" on the page

- **My reviews:** "Edited {date}" next to "Written {date}".
- **Product page (`ProductReviews`):** "Edited {date}" next to the date, when `editedAt` is set.
- **The product page's "already reviewed" note:** the link text becomes "See or edit it in My reviews".

### Tests (vitest)

- Edit opens prefilled; Cancel and Escape; the discard question.
- Save sends JSON without photos and multipart with them, the photo count is limited by the photos left, and the pending note logic works.
- Server field errors are shown; the success message and focus are right; "Edited" shows on both pages.
- The Bangla texts exist.

## 3. Admin (+ its BFF)

- **Admin BFF:**
  - the review mapping gains `editedAt`;
  - the list filter `edited` (true → `edited=1`);
  - proxy tests in `frontend/server/api.adminPhase24.test.js`.
- **Reviews page:**
  - an "Edited" badge (text, with a tooltip/description "Edited by the customer on {date}") on edited reviews;
  - the filter select gains an "Edited" choice, either in a new select labelled "Changes" (Any / Edited by the customer) or as an option, whichever fits the existing filter bar;
  - tests.

## 4. Browser suite `e2e/edit-reviews.mjs` (after `my-reviews` in `run-all.mjs`)

It records and restores `catalog.reviews_require_approval` and `catalog.review_photos_enabled`, creates its own product, and cleans up (Ava's reviews on it, the product) in `finally`. Ava writes the review through the API.

1. Ava writes a 3-star review (approval required). Admin approves it. The product shows 3 stars and review count 1.
2. My reviews → "Edit review":
   - the form is prefilled;
   - axe passes with the form open;
   - Cancel with no change closes it;
   - change the text, then Escape → "Discard your changes?" → "Keep editing" → the text is still there.
3. Change the stars to 5 and the text, then "Save changes":
   - the message plus "after approval";
   - the badge "Waiting for approval";
   - "Edited …" is shown.
   The public product page then no longer lists the review and the count is 0, the API says pending, and the audit log has `review.edited_by_customer`.
4. Admin:
   - the Reviews page shows the "Edited" badge;
   - the Edited filter lists it;
   - approve it → the product shows 5 stars, "Edited …" on the public review.
5. **Approval off, no photos:**
   - edit the text → "Published" straight away, no "after approval" note;
   - the public page shows the new text at once (a fresh browser).
6. **Photos on:**
   - add 2 photos through the edit form → pending, even with approval off;
   - try to add 2 more: the field allows only 1 ("You can add 1 more photo.").
7. **An unchanged save:** no new audit entry, and the status stays.
8. **Another customer:** Ben's PATCH of Ava's review → 404 through the API.
9. Bangla:
   - the Edit button and Save button in Bangla;
   - the "Edited" text in Bangla;
   - no sideways scroll at 390 px with the form open;
   - axe passes.
10. Clean-up and no page errors.

## 5. Docs

- README progress row **B28**.
- SQA_REPORT "Phase 24".
- LEARNING_LOG entry.
- `docs/I18N.md` new words.
- This contract marked built.
- CLAUDE.md B1–B28.
