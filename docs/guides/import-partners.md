# Importing partners and customers

Switching referral tools? Import your partners and the customers they already brought, so the
old links and discount codes keep working and those customers keep earning for the same
partner. Importing never creates commissions: the ledger only ever records payments a billing
provider verified. Commissions the old tool still owes are not imported — pay those in the old
tool.

Open **Partners → Import** and choose where to import from: [Affonso](#from-affonso),
[Rewardful](#from-rewardful) and [Tolt](#from-tolt) are read directly, any other tool through CSV
files. The preview, the import and what happens to each row
are the same for both.

For files, choose one or both for a program:

- [`partners.csv`](#partnerscsv): who your partners are, with their links, terms and discount codes.
- [`customers.csv`](#customerscsv): which partner each existing customer belongs to.

Both can go in together: a customer may belong to a partner created by the same import.

The two formats below are public and stable. New columns may be added; a column listed here is
never renamed or removed, so a script that writes these files keeps working. Files are CSV
(comma, semicolon or tab), UTF-8, at most 2,000 rows and 1 MB each; in Excel, save as “CSV
UTF-8”. The order of the columns does not matter, and columns we do not know are left out.
With other headings, the page matches what it recognises and you choose the rest.

## `partners.csv`

One row per partner:

| Column | Meaning |
|---|---|
| `name` | required for a new partner |
| `email` | required; matched case-insensitively |
| `codes` | the referral codes in the links they already share; several separated by `\|` or spaces. Without any, one is generated from the name |
| `external_id` | your own id for the partner, unique per program |
| `group` | the name of a partner group. If the program does not have it, the preview asks for its terms and the import creates it |
| `commission` | terms of their own: a percentage (`25` or `25%`; `0%` counts as set) or an amount per payment with its currency (`10 USD`) |
| `discount_codes` | the discount codes they already share; several separated by `\|` or spaces |

```csv
name,email,codes,external_id,group,commission,discount_codes
Ada Example,ada@example.com,ada-creator|ada-videos,ext-100,Core Creators,25%,ADA10
Grace Example,grace@example.com,grace,,,10 USD,
```

Imported partners are approved straight away. They need no account: when they first sign in
with this email, their account is linked to what was imported. How they want to be paid is
theirs to enter, so it is never part of a file.

An email that is already a partner in the program is left exactly as it is — status, name,
group, terms and external id do not change; only codes from the file that the partner does not
have yet are added. Someone who is pending, was rejected or has left gets no codes: that row is
an error.

Codes are checked case-insensitively against every referral code, promotion code and requested
code in the instance, and against the rest of the file. A taken or malformed code makes that
row an error, never a silent rename.

**Discount codes** must exist and be active in the connected payment provider: after the
import, each one is looked up there by its text and linked to its partner. Nothing is created
or changed in the provider. The page shows the progress and lists the codes it could not link;
fix those and import the same file again, and only the missing ones are looked up. Partners
without a discount code in the file get one if the program gives customers a discount, created
in the payment provider by a background job.

## `customers.csv`

One row per customer:

| Column | Meaning |
|---|---|
| `customer_id` | required; the id in the payment provider (for Stripe, `cus_…`; for Waffo Pancake, the customer's email address). Only connected providers are offered: Stripe, Paddle, Polar, Creem, Dodo Payments and Waffo Pancake |
| `partner_email` | the partner this customer belongs to — this or the next column, or both |
| `partner_code` | that partner's referral code |
| `first_payment_date` | important: when this customer first paid (`YYYY-MM-DD`) |

```csv
customer_id,partner_email,partner_code,first_payment_date
cus_example123,ada@example.com,,2024-03-15
cus_example456,,grace,
```

Only customers who still pay matter: past payments are not imported, so a customer who left
long ago changes nothing.

A customer who already belongs to a partner is never moved: the same partner again is
unchanged, another partner is a row error. Pending, rejected and departed partners cannot take
customers this way. If the partner's own row in `partners.csv` has a problem, their customers
are skipped with it, and the error names that line.

**Why the date matters.** *First payment only* and *12 months* programs count from the
customer's first payment. With a date, that window started on the old platform, so an old
customer is not paid as new again. Without a date the customer counts as new — the preview
tells you how many rows have no date. The date is also when the customer appears in reports,
rather than the day of the import.

## From another platform

Choose the platform under **Import from** and enter its API key. The key is used for the preview
and the import and is never stored or logged. Nothing is changed in the platform. Up to 10,000
partners and 10,000 customers are imported at once.

Whichever platform it is:

- **Program terms are not copied.** Set the program's commission, duration and hold period to
  what you had, and those of each group in the preview.
- **Terms of one partner** that cannot be carried over make that partner a skipped row. Download the
  skipped rows, write the commission as `25%` or `10 USD`, and import that file as CSV. Then import
  from the platform again for the partner's customers.
- **Customer ids** must be those of the payment provider (`cus_…` for Stripe). If your site sent the
  platform ids of your own, the preview reports every customer; use `customers.csv` instead.
- **Trials** count as customers without a first payment date. Who neither paid nor has a customer id
  is left out, and counted.
- **The parameter in the links** (`via` in `?via=ada`) is offered as a legacy link parameter, so
  links shared before keep working.

### From Affonso

Create the key in [Affonso under Connect → API](https://affonso.io/app/affiliate-program/connect/api)
with `read:affiliates`, `read:referrals` and `read:program`, and delete it when you are done.

| In Affonso | Here |
|---|---|
| Approved affiliates | partners. Pending and rejected ones are left out, and counted |
| Tracking ID | the referral code |
| Group | the group of the same name; Affonso's default group is no group here |
| Commission override | the partner's own commission, when it is one percentage of every sale |
| Coupons | discount codes, linked after the import like those of a file |
| Referrals with a customer id | customers, dated by when Affonso says they converted. Rejected ones are left out, and counted |

An override that is a fixed amount, which Affonso gives without its currency, or that is for some
products only, makes the partner a skipped row. A length or hold period in an override is not
carried over.

### From Rewardful

The key is the API Secret on Rewardful's
[Company Settings](https://app.getrewardful.com/company/edit) page. It gives full access to your
account and cannot be limited; Rewardful's support can replace it when you are done.

| In Rewardful | Here |
|---|---|
| Active affiliates | partners. Disabled and suspicious ones are left out, and counted |
| Links | referral codes, all of them |
| Campaign | the group of the same name; the default campaign is no group here |
| Coupons that are not archived | discount codes, linked after the import like those of a file |
| Leads and conversions | customers, dated by when they first paid. Deactivated referrals are left out, and counted |

- **Links with the code after a `#`** (`example.com/#via=ada`, a setting of the campaign) do not
  work here. Their partners and codes are imported, but they have to share their new link.
- **Other link parameters** your site accepts through `data-rewardful-params` are not in the API:
  add them as legacy link parameters yourself.
- Rewardful limits how fast it can be read: with 10,000 customers, the preview and the import each
  take about a minute.

### From Tolt

Create the key in [Tolt](https://app.tolt.com) under **Settings → Integrations → Tolt API**. It gives
full access to your account and cannot be limited; revoke it when you are done.

| In Tolt | Here |
|---|---|
| Active partners | partners, with your `external_id`. Pending, rejected and suspended ones are left out, and counted |
| Links | referral codes, all of them |
| Group | the group of the same name; Tolt's default group is no group here |
| Partner or link override in a flow | a skipped row: Tolt does not say what the override is, only whose |
| Promotion codes of a partner | discount codes, linked after the import like those of a file |
| Customers | customers by their customer id, dated by when they first paid |

- **One program.** A key reads every program of the account. If more than one has active partners,
  nothing is imported; use CSV files, one program at a time.
- **Links of a Tolt campaign** are not in the list the API gives: add those codes to the partner
  yourself.

## Preview, import, errors

**Preview** shows how many partners and customers will be created, how many rows are already
imported, the groups to create, and every row with a problem, by line number (or by name, when
there is no file). Nothing is
written until you press the import button, which names the numbers it will import. The server
re-reads the files, or the other tool, for the import itself, and importing twice changes nothing
the second time.

Rows with problems are skipped; the rest import normally. After the import you can download
the skipped rows of each file as a CSV with the reason on each row, fix them, and import that
file.

Two options are on the import itself:

- **Approval email** (off by default): emails the newly imported partners that they are
  approved. The preview says how many people that is.
- **Legacy link parameters** (owner only): the old tool's parameter name, such as `ref` in
  `?ref=…`, so links shared before keep working. Several are separated by commas.

Every import writes one audit record per file with the counts (created, unchanged, codes added,
errors). The files themselves are not stored, nor is the key of another tool.

## Finishing the switch

1. Replace the old tool's script on your site with ours, and pass our metadata at checkout.
2. Once ours is live, import once more, from new files if you use files. Only what is new since the first import is
   added.
3. Disconnect the old tool from your payment provider, so no payment earns a commission twice.
4. Pay what the old tool still owes your partners, in that tool.
