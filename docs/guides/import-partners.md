# Importing partners and customers

Switching referral tools? Import your partners and the customers they already brought, so the
old links keep working and those customers keep earning for the same partner. Importing never
creates commissions: the ledger only ever records payments a billing provider verified.
Commissions the old tool still owes are not imported — settle those in the old tool first.

Open **Partners → Import**. You import one program at a time, in two kinds of file:

- **Partners**: who they are and which codes they already use.
- **Customer ownership**: which partner each existing customer belongs to.

## Partners file

One row per partner. Columns are matched by heading (the page guesses; you can change any
guess):

| Column | Meaning |
|---|---|
| Name | required for a new partner |
| Email | required; matched case-insensitively |
| Referral codes | optional; several codes separated by `\|` or spaces. Without codes, one is generated from the name |
| External id | optional; your own id for the partner, unique per program |
| Group | optional; the name of a group that already exists in this program (groups are not created by an import) |
| Commission % | optional; a personal commission percentage (0% counts as set) |

Imported partners are approved straight away. If an account with the same email already
exists, the partner is linked to it. An email that is already a partner in the program is left
exactly as it is — status, name, group, terms and external id do not change; only referral
codes from the file that the partner does not have yet are added. Someone who is pending, was rejected
or has left gets no codes: that row is an error.

Codes are checked case-insensitively against every referral code, promotion code and requested
code in the instance, and against the rest of the file. A taken or malformed code makes that
row an error, never a silent rename.

## Customers file

One row per customer:

| Column | Meaning |
|---|---|
| Customer id | the id in the payment provider (for Stripe, `cus_…`). Only connected providers are offered: Stripe, Paddle, Polar, Creem and Dodo Payments |
| Partner email | the partner this customer belongs to — or the next column, or both |
| Partner code | that partner's referral code |
| First payment date | optional, but important: when this customer first paid on the old platform (`YYYY-MM-DD`) |

A customer who already belongs to a partner is never moved: the same partner again is
unchanged, another partner is a row error. Pending, rejected and departed partners cannot take
customers this way.

**Why the date matters.** *First payment only* and *12 months* programs count from the
customer's first payment. With a date, that window started on the old platform, so an old
customer is not paid as new again. Without a date the customer counts as new — the preview
tells you how many rows have no date. The date is also when the customer appears in reports,
rather than the day of the import.

## Preview, import, errors

Upload a CSV file or paste its contents (comma, semicolon and tab separators are recognised;
UTF-8, at most 2,000 rows and 1 MB; in Excel, save as “CSV UTF-8”). **Preview** shows how many partners or customers will be
created, how many rows are already imported, and every row with a problem, by line number.
Nothing is written until you press the import button, which names the number it will import.
The server re-reads the file for the import itself, so previewing twice is safe, and importing
the same file twice changes nothing the second time.

Rows with problems are skipped; the rest import normally. After the import you can download
the skipped rows as a CSV with the reason on each row, fix them, and import that file.

Two options are on the import itself:

- **Approval email** (off by default): emails the newly imported partners that they are
  approved. The preview says how many people that is.
- **Legacy link parameter** (owner only): the old tool's parameter name, such as `ref` in
  `?ref=…`, so links shared before keep working.

If the program gives customers a discount, each imported partner's promotion code is created
in the payment provider afterwards by a background job — the import itself stays fast, and a
code that cannot be created is retried by the queue.

Every import writes one audit record with the counts (created, unchanged, codes added,
errors). The file itself is not stored.
