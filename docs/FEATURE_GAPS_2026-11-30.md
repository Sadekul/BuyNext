# Missing features check (2026-11-30)

A read-only check of the whole project against what a normal online store must have, after phase 28. It looked at the code itself (every API route, storefront page, admin page and database table), not only the docs. Nothing was changed.

**Overall:** the core of an online store is complete: catalog, search, cart, checkout, card / bKash / Nagad / cash on delivery payments, couriers, invoices, returns and refunds, reviews, wishlist, coupons, gift cards, points, newsletter, SMS, reports, staff roles, two-step sign-in, backups, and the whole store in Bangla. The gaps below are smaller features that shoppers or staff will notice once the store is used every day.

This list carries on from the **Missing features** in [REVIEW_2026-11-29.md](REVIEW_2026-11-29.md) (F1–F17), so the numbers start at F18. Items marked *(promoted)* were in that review's nice-to-have paragraph and are moved up here because Bangladeshi shoppers expect them.

Size: S = a day or less, M = a few days, L = a phase on its own. Status: **open** until a phase builds it (then the phase is named).

## Must-have before a real launch

| # | What's missing | Why it matters | Where we checked | Size | Outside account | Status |
|---|---|---|---|---|---|---|
| F18 | **Change password while signed in** (current password + new password, other devices signed out) | Every store has it; today the only way is *Forgot password* by email, which breaks for phone-only customers (F1) | No route for it in `backend/routes/api.php`; [ProfileController.php:35](../backend/app/Http/Controllers/Api/V1/ProfileController.php#L35) changes only name and phone; the profile page has no password form | S | No | open |
| F19 | **A note for the delivery person at checkout** ("call before coming", "near the mosque"), shown on the order page, packing slip and sent to the courier | Bangladeshi addresses are often vague; couriers rely on these notes. Without it, customers put directions in the address line | [PlaceOrderRequest.php](../backend/app/Http/Requests/PlaceOrderRequest.php) has no note field (the order's `note` column is for staff) | S | No | open |
| F20 | **Staff edit an order after it's placed**: delivery address and phone, items and quantities, with totals, delivery charge, stock and any discount worked out again; only before it is shipped or booked with a courier; every change in the order history and audit log | During the cash on delivery confirmation call, customers often ask to change the address or add one more item. Today staff must cancel and make a new phone order | [Admin OrderController.php:133-140](../backend/app/Http/Controllers/Api/Admin/OrderController.php#L133-L140) accepts only status, payment, staff note and cash collected | M–L | No | open |
| F21 | **A "replace" return really sends a replacement**: approving it makes a free replacement order (same items, stock taken, linked to the return) that goes through the usual shipping and courier steps | Today the customer is told "We'll send you a replacement", but nothing is created and no stock is taken; staff must remember to do it by hand | [OrderReturn.php:38](../backend/app/Models/OrderReturn.php#L38) has `replace`, but it only changes the email text ([ReturnStatusMail.php:55](../backend/app/Mail/ReturnStatusMail.php#L55)) | M | No | open |
| F22 | **Brand management**: an admin page to add, rename and merge brands (logo, Bangla name, SEO text), choosing the brand from a list on the product form; a "Shop by brand" page in the store (`/brands/:slug`) | Brands are made by typing a name on a product, so "Samsung" and "samsung " become two brands; staff can't fix them; shoppers can filter by brand but have no brand page | [ProductController.php:431](../backend/app/Http/Controllers/Api/Admin/ProductController.php#L431) uses `Brand::firstOrCreate` by name; no brands admin route or storefront route | M | No | open |

## Should-have

| # | What's missing | Why it matters | Where we checked | Size | Outside account | Status |
|---|---|---|---|---|---|---|
| F23 | **Ask to cancel a paid or confirmed order** from *My orders* (with a reason); staff accept (cancel and refund as today) or decline with a message | Today the page just says "Contact us"; customers then message on Facebook and the request isn't recorded | [V1 OrderController.php:131](../backend/app/Http/Controllers/Api/V1/OrderController.php#L131): only unpaid, unshipped orders can be cancelled online | S–M | No | open |
| F24 | **Buy again** on each past order: puts the items still for sale into the cart at today's prices and says which ones aren't available | Cheap repeat sales (groceries, cosmetics, baby products) | No such button in `frontend/src/pages/OrdersPage.jsx` or `OrderDetailsPage.jsx` | S | No | open |
| F25 | **Product questions and answers** *(promoted)*: shoppers ask on the product page, staff answer in the admin, answers shown to everyone after approval, in English and Bangla | Shoppers ask a lot before buying; today they must use Facebook, and the answer helps only one person | No questions table, route or page | M | No | open |
| F26 | **Product video and size guide** *(promoted)*: a YouTube link shown in the photo gallery (loaded only when clicked); a size chart per category or product | Clothes and shoes return less when sizes are clear; videos sell gadgets | No video or size-guide fields on products | S–M | No | open |
| F27 | **Pre-order and backorder**: a product can be ordered while out of stock, with "Ships around {date}", an optional advance payment (cap from F3) and the order held until stock arrives | Lets the store sell new arrivals before they land; F3's pre-order rule assumes this exists | Out of stock means "can't be bought"; no pre-order setting | M | No | open |
| F28 | **Sign in with Google or Facebook** *(promoted)*: linked to an existing account by confirmed email, never creating a second account | Very common in Bangladesh; fewer forgotten passwords. Pairs with F11 (phone sign-in) | No social sign-in in the API or the sign-in service. Tests must use fakes only (no real Google calls) | M | Google / Meta app (free) | open |
| F29 | **Store closed / holiday notice** (e.g. Eid): a banner with a date, and a choice to keep taking orders ("ships after {date}") or pause checkout | Couriers stop over Eid; customers should know before paying | No such setting | S | No | open |

## Nice-to-have (depends on how the business grows)

New in this check:

- **Store pickup**: the customer collects the order from your shop or a pickup point (no delivery charge).
- **Delivery time slots** for Dhaka (morning / evening).

Already in the 2026-11-29 review's nice-to-have list (not repeated as F numbers): bundles / "frequently bought together", refer-a-friend codes, web push notifications, EMI on cards, direct bKash checkout, a flash-sale page with a real end time, suppliers and purchase orders, several warehouses, shop counter sales (POS), several sellers in one store, bulk SMS campaigns, courier payout statements from the courier's system, image CDN / AVIF.

## Suggested order

1. **Next phase (small, high value):** F18, F19, F24, F29.
2. **Then the order-handling phase:** F20 and F21 (both change orders, stock and totals after checkout, so they share one contract and one set of money tests), with F23.
3. **From the 2026-11-29 review, still before launch:** F1 (phone-only orders), F2 (Facebook link previews), F3 (legal deadlines), F4 (real policy pages: the text is the owner's), F5 (bot and fake-order protection).
4. **After launch:** F22, F25–F28, then the rest of F6–F17 as the business needs them.

The launch set-up tasks (switch to taka, remove the demo accounts from the live database, off-site backups, uptime monitor, scheduler and worker running) are listed under **Launch readiness** in [REVIEW_2026-11-29.md](REVIEW_2026-11-29.md#launch-readiness-not-features); they are not features but launch depends on them too.
