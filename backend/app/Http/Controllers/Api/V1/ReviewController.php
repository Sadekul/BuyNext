<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Http\Resources\ProductResource;
use App\Models\Product;
use App\Models\Review;
use App\Models\ReviewPhoto;
use App\Services\Reviews;
use App\Services\ReviewWriter;
use App\Services\RewardPoints;
use Closure;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Storage;

/**
 * Customers writing reviews. Staff approve them first unless Settings → Catalog says otherwise.
 * Phase 22: with Settings → Catalog → review_photos_enabled, up to 3 photos per review (always
 * checked by staff first), and the public address of a photo once its review is approved.
 */
class ReviewController extends Controller
{
    /**
     * POST /api/v1/products/{id}/reviews { rating 1-5, title?, comment } (customer token)
     * → 201 { data: { ...review, status } }. One per customer per product: 422 code already_reviewed.
     *
     * Phase 22: also multipart/form-data with photos[] (0–3 files, JPEG/PNG/WebP, 5 MB each). Every
     * photo is checked and cleaned before anything is saved (all or nothing); a review with photos is
     * always pending. Photos while the setting is off: 422 code photos_disabled.
     *
     * Phase 24: the rules, messages and photo handling live in ReviewWriter (shared with editing).
     */
    public function store(Request $request, int $id, Reviews $reviews, ReviewWriter $writer): JsonResponse
    {
        $product = Product::forSale()->find($id);
        if (! $product) {
            return response()->json(['message' => __('Product not found.')], 404);
        }

        // Phase 24: the rules, messages and photo handling are shared with editing (ReviewWriter).
        $data = $writer->validate($request);

        $customer = $request->user();
        if (Review::where('product_id', $product->id)->where('customer_id', $customer->id)->exists()) {
            return $this->alreadyReviewed();
        }

        $verified = ReviewWriter::verifiedPurchase($customer->id, $product->id);
        // Phase 22: every photo is checked and cleaned before anything is written.
        $photos = $writer->cleanPhotos($writer->photos($request));
        $status = $writer->newStatus((bool) $photos);

        try {
            $review = $writer->transaction(function (Closure $storePhotos) use ($product, $customer, $data, $verified, $status, $reviews, $photos) {
                $review = Review::create([
                    'product_id' => $product->id,
                    'customer_id' => $customer->id,
                    'status' => $status,
                    // "Nadia R.": the first name and the last name's initial.
                    'author_name' => trim($customer->first_name.' '.mb_substr((string) $customer->last_name, 0, 1).($customer->last_name ? '.' : '')),
                    'rating' => $data['rating'],
                    'title' => $data['title'],
                    'comment' => $data['comment'],
                    'verified_purchase' => $verified,
                    'created_at' => now(),
                ]);
                $storePhotos($review, $photos);
                if ($status === 'approved') {
                    $reviews->refresh($product->id);
                    app(RewardPoints::class)->review($review); // phase 11: the review bonus
                }

                return $review;
            });
        } catch (UniqueConstraintViolationException) {
            return $this->alreadyReviewed(); // two submits at once (the files are already deleted)
        }

        return response()->json(['data' => [...ProductResource::publicReview($review->load('photos')), 'status' => $review->status]], 201);
    }

    /**
     * Phase 22: GET /api/v1/review-photos/{name} → the photo's bytes, only while it isn't hidden, its
     * review is approved and the review's product isn't deleted. Everything else (including a name that
     * isn't {32 hex}.{jpg|png|webp}) is the same 404, so nobody can tell "pending" from "doesn't exist".
     * A short browser cache: a photo staff hide disappears from the store within minutes.
     */
    public function photo(string $name): Response|JsonResponse
    {
        $photo = preg_match(ReviewPhoto::NAME_PATTERN, $name) ? ReviewPhoto::where('name', $name)->where('hidden', false)
            ->whereHas('review', fn ($q) => $q->where('status', 'approved')->whereHas('product', fn ($p) => $p->withoutTrashed()))->first() : null;
        $bytes = $photo ? Storage::disk('local')->get($photo->path) : null;
        if ($bytes === null) {
            return response()->json(['message' => __('Photo not found.')], 404);
        }

        return self::photoResponse($photo, $bytes, 'public, max-age=300');
    }

    /** The bytes of a review photo with the safety headers (also used by the admin's photo endpoint). */
    public static function photoResponse(ReviewPhoto $photo, string $bytes, string $cacheControl): Response
    {
        return response($bytes, 200, [
            'Content-Type' => $photo->contentType(),
            'Cache-Control' => $cacheControl,
            'X-Content-Type-Options' => 'nosniff',
            'Content-Security-Policy' => "default-src 'none'; sandbox",
        ]);
    }

    private function alreadyReviewed(): JsonResponse
    {
        return response()->json([
            'message' => __('You have already reviewed this product.'),
            'code' => 'already_reviewed',
            'errors' => ['product' => [__('You have already reviewed this product.')]],
        ], 422);
    }
}
