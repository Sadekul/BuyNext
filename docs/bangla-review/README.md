# Bangla wording review: how to fill in the spreadsheet

Every Bangla text BuyNest shows is listed in **[bangla-review.csv](bangla-review.csv)**: 2,030 texts, each next to its English. Claude drafted the Bangla, so it needs checking by a native speaker before real shoppers see it. You read it, type corrections in one column, and Claude copies them into the store with a script that checks each one first.

## 1. Open the spreadsheet

Use any of these:

- **LibreOffice Calc:** open the file. In the import window choose *Character set: Unicode (UTF-8)* and *Separated by: Comma*.
- **Excel:** double-click the file. The Bangla shows correctly because the file starts with a special mark that tells Excel it's UTF-8.
- **Google Sheets:** *File → Import → Upload* the file.

The columns:

| Column | What it is | Do you change it? |
|---|---|---|
| `id` | Where the text lives (file and name) | **No**: the script needs it exactly as it is |
| `area` | Which part of the store (Cart, Checkout, My account…) | No (sort or filter by it) |
| `english` | The English text | No |
| `bangla` | Today's Bangla | **No**: type your version in `correction` instead |
| `correction` | Empty | **Yes**: your better Bangla, only where today's needs a change |
| `note` | Empty | Optional: a question or a comment for Claude |

Leave `correction` empty when the Bangla is fine. You don't have to do everything in one go: save, close, and continue later.

## 2. Where to start (most-seen first)

Filter the `area` column and go in this order:

1. **Everywhere (header, footer, buttons)**: shown on every page.
2. **Products, search and reviews**, **Cart**, **Checkout**: what every buyer reads.
3. **Sign in and sign up**, **My account**, **Orders, returns and invoices**.
4. **Emails and PDF invoices**, **Messages from the server**, the rest.

**A word that's wrong everywhere?** Don't correct it row by row. Write it in a note, or just tell Claude, for example: "use উপমোট instead of সাবটোটাল everywhere". Claude will replace it in every text and show you the list.

The shared word list (glossary) is in [docs/I18N.md](../I18N.md#glossary-shopper-facing-bangla). Checking it first keeps the words the same across the whole store.

## 3. Keep the special parts exactly as they are

Some texts contain parts the store fills in or turns into links. Your correction **must keep them, character for character**. You may move them around in the sentence:

| Part | Example | What it is |
|---|---|---|
| `{{count}}`, `{{count, number}}`, `{{name}}` | `{{count, number}}টি পণ্য` | A number or name the store puts in (`, number` writes it in Bangla digits) |
| `:max`, `:count` | `সর্বোচ্চ :maxটি ছবি` | The same idea, in messages from the server |
| `<signin>…</signin>`, `<page>…</page>` | `<signin>সাইন ইন</signin> করুন` | The words between the tags become a link |

If a correction loses or changes one of these, the script **refuses that row** and says why. Nothing breaks, and you can fix the row and try again.

## 4. Save and hand it back

Save as **CSV** with the same name and place: `docs/bangla-review/bangla-review.csv`. Then:

- **LibreOffice:** *File → Save As → Text CSV*, keep the format, choose *Character set: Unicode (UTF-8)*.
- **Excel:** *File → Save As → CSV UTF-8 (Comma delimited)*. Plain "CSV" loses the Bangla.
- **Google Sheets:** *File → Download → Comma-separated values*, then put the file back in `docs/bangla-review/`.

Then tell Claude: **"I filled in the Bangla review"**. Claude will:

1. run `node frontend/scripts/bangla-review.mjs apply --dry-run` and show you every change and any refused row;
2. after you agree, apply them and run the language tests and the Bangla browser suite;
3. commit, and you `git push`.

## Not in this spreadsheet

- **Laravel's standard form messages** (`backend/lang/bn/validation.php`, 218 texts such as "The email must be a valid address."). They are stored as program code, so Claude will show them separately if you want to review them too.
- **Store content you type in the admin**: product names, categories, home page texts and banners. Edit their Bangla fields in the admin (Catalog → Categories, Content → Home page). The demo drafts are listed in [docs/I18N.md](../I18N.md#bangla-drafts-of-the-demo-content-please-review).

## For developers

`node frontend/scripts/bangla-review.mjs export` makes a fresh spreadsheet from today's files. Run it again after adding texts, but only when no review is in progress, because it overwrites the file. `apply [file] [--dry-run]` reads one. Tests: `frontend/scripts/bangla-review.test.js`.
