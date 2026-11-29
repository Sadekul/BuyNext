<?php

namespace App\Mail;

use Illuminate\Mail\Mailable;
use Illuminate\Mail\Mailables\Content;
use Illuminate\Mail\Mailables\Envelope;

/**
 * Phase 25: the daily sales email (App\Services\DailySummary renders it). Sent
 * straight away, not queued, like the other staff emails; one per recipient.
 */
class DailySummaryMail extends Mailable
{
    public function __construct(public string $mailSubject, public string $emailHtml, public string $emailText)
    {
        $this->locale('en'); // the admin is English only
    }

    public function envelope(): Envelope
    {
        return new Envelope(subject: $this->mailSubject);
    }

    public function content(): Content
    {
        return new Content(view: 'emails.template', text: 'emails.template-text');
    }
}
