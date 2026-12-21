# Risk hints

Before you approve or pay someone, it helps to know where something looks unusual. **Partners →
Risk hints** lists those places as hints: evidence for you to look at, never a verdict. A hint
never suspends anyone, withholds a commission or blocks a payout, and partners never see hints.
You dismiss a hint (with an optional note for your team) or confirm it by suspending the partner —
your call, as with any suspension. Hints also appear on the partner's page, and a payable partner
with an open hint is labelled on the payouts page.

## What is checked

Every 6 hours (`RISK_SWEEP_CRON`, default `0 */6 * * *`) and whenever you press **Check now**:

- **Same payout details** — two different accounts use the same PayPal email or payer id, Wise
  email, bank account (IBAN, or account number with its bank or routing code) or Alipay id. One
  person in two programs is not a match. Family members or one company sharing an account can be
  perfectly fine — open both partners and compare. When many accounts share one destination (an
  agency), each hint names a few of them, not all.
- **One-time email domain** — the partner's or the account's email is on a disposable-email domain
  list (a subdomain counts; the list is bundled, CC0, from
  [disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains)).
- **Advertising clicks** — in one calendar month, at least 5 non-bot clicks whose landing page
  carries an advertising click id (`gclid`, `gbraid`, `wbraid`, `msclkid`) or a paid `utm_medium`
  (`cpc`, `ppc`, `paid_search`). Some programs allow advertising; check your rules first. Clicks
  through your short links keep those parameters in the recorded click, but a custom short link
  that redirects on your own site may drop them before the click is recorded.
- **Possible self-referral** — purchases made in a month with the partner's own email. They never
  earn a commission; the hint only gathers them.

Pending applications are checked too. Rejected partners, partners who left, and deleted accounts
are not: their open hints close at the next check. Deleting an account deletes its hints.

## What is stored

Each hint stores the kind, what it was first and last seen at, its status and a short piece of
evidence: the other partners involved, the email domain, or the month and counts. Payout details
themselves are **never** stored in a hint, an event, the audit log or anywhere else: the check
decrypts them in memory, compares, and throws the values away. If details can no longer be read
(for example `AUTH_SECRET` changed without the previous secret kept), the check treats that
account as unknown and leaves its hints alone rather than clearing them.

Dismissed hints stay dismissed even when a later check finds the same thing again; a new month or
another person sharing the details raises a new hint. Shared-payout and one-time-email hints clear
themselves once the details or email change; monthly hints stay until you deal with them.

New hints are also sent as `partner.flagged` webhook and chat events (ids and kind only). When one
check finds more than five, chat channels get a single summary message instead of one per hint.

No schedule wanted? Set `RISK_SWEEP_CRON` to empty; **Check now** still works.
