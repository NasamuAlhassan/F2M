# Running the pilot on manual payments

For the first real sales (your Full Idea doc, §17) no money has to move through
the app. Set `PAYMENT_PROVIDER=manual` and people move the money; the app keeps
the record, the ledger and every message exactly as on a live rail.

## Settings

| Variable | Value |
|---|---|
| `PAYMENT_PROVIDER` | `manual`. Start on an empty database: an order the mock rail funded before the switch gets no payout on the manual rail (the server logs `[payouts] … not collected on the manual rail`) and waits for a person |
| `MANUAL_PAY_TO_NUMBER` | the MoMo number buyers send to (required) |
| `MANUAL_PAY_TO_NAME` | the name that number is registered under (shown to buyers) |
| `MANUAL_PAYMENT_DUE_HOURS` | hours before an unrecorded payment is shown as overdue (default 48). It never fails by itself |
| `ADMIN_USER_IDS` | the reviewers' Supabase user ids: they record payments and decide claims (see supabase/README.md) |
| `SIMULATOR_ENABLED` | `false`. While it is on, `/ussd` and `/voice` accept anyone as any phone, `/api/dev/sms` shows anyone's texts, and anyone can upload a practice recording. The server warns at start if it is on with manual payments |
| `GRADING_PROVIDER` | `hf` (with its key). The stand-in grader's verdict comes from the photo bytes, which the uploader can choose, so with manual payments it is refused and an order waits after pickup until an inspector grades it |
| `CARRIER_WEBHOOK_TOKEN` | a new long random string, made when the simulator goes off. A value set while it was on may have been sent to callers, so do not reuse it |

## The loop

1. **Buyer pays.** An accepted order shows the buyer `payInstructions` (amount, the
   number, and a reference like `F2M-3FA9C1` to write on the MoMo payment). Transport
   fees appear the same way.
2. **Reviewer records it.** `GET /api/admin/payments` lists money to look for
   (`collect`) and money to send (`send`), oldest first, with a `dueBy` time and an `overdue` flag.
   Nothing expires on its own: check the statement before marking anything failed.
   When the MoMo statement shows it, `POST /api/admin/payments/:id/settle`
   `{outcome: "successful", reference: "<MoMo transaction id>"}`. The order is funded
   and the farmer is told. `outcome: "failed"` follows the usual funding-failure path.
3. **F2M sends.** The advance at pickup, the balance on receipt, and the driver's fee
   show up as `send` tasks with the person's MoMo number and amount. Send it from the
   MoMo account, then record the transaction id the same way.
4. **Refunds.** A cancelled order, a claim's deduction or a payment that arrived too late is money
   F2M owes the buyer. `GET /api/admin/refunds` lists it; send it, then
   `POST /api/admin/refunds/:contractId/sent` `{amount, reference}`.
5. **Claims** are decided at `/api/admin/claims`.

Only a manual payment can be settled this way; simulated ones settle themselves.
Each settlement stores who recorded it and the reference. A reference already used is refused
(`DUPLICATE_REFERENCE`) unless you send `allowRepeat: true` for one transfer covering two.

Do not switch `PAYMENT_PROVIDER` while manual payments are still open: only the rail that made a
payment is asked about it.

## The platform fee

`PLATFORM_FEE_PERCENT` (default 0) adds F2M's fee on top of the goods. The buyer's payment
instruction is then goods + fee; the farmer is still paid the full price. The fee is held with
the order, earned when it settles, and refunded if the order is cancelled. A claim's deduction
does not reduce the fee. The percent is frozen on each order when it is made. For the pilot,
0 to 3 is the range the research supports (`docs/COSTS.md`); ask the first buyers.

## Verifying people

Everyone starts **unverified**. A reviewer sets a standing at `POST /api/admin/verification`
`{kind: farmer|buyer|driver, id, level: unverified|partly|verified, checks: [phone, identity,
momo_name, location, references], note}`; `GET /api/admin/people?kind=&q=&level=` finds people.
**Verified** needs `identity` and `momo_name` both checked. Each change is a new row (who, when, what
was checked); nothing is overwritten. The standing, with a plain-words `meaning` that says what it
does not guarantee, shows on the order page (`people.*.verification`), the marketplace
(`farmerVerification`) and the driver directory (`verification`).

## Independent inspectors

Either side of an order can ask for one, from the order page (`POST /api/deals/:id/inspection`) or
on a basic phone (My lots → the order → **3. Ask for an inspector**). A reviewer appoints inspectors
once (`POST /api/admin/inspectors` `{userId, name, phone, regionCode, credentials}`, where `userId`
is their Supabase UID) and sends one to each request (`/api/admin/inspections`). An inspector who is
the order's farmer, buyer or driver is refused.

The inspector records a grade, what they saw, and only what they actually measured (weight,
moisture). While the order has no final grade, that finding **is** the grade and cannot be disputed.
Later it is evidence the claim reviewer sees. Before a grade, the AI grade waits when F2M has sent
someone, for `INSPECTION_DUE_HOURS` (24). A disputed grade is never graded by the AI again: every
dispute books an inspector, whose grade is final (D-070). A farmer who asks for an inspector inside
their grade window is disputing the grade.

The app charges nothing for an inspection and pays the inspector nothing: who pays, and how much,
is yours to decide and settle outside it.

## Drivers who do not come

A driver can give a funded job back before loading (website, or **3. I cannot make it** on a basic
phone). A driver who neither loads nor reports being at the farm within `DRIVER_PICKUP_DUE_HOURS`
(24) is replaced: three quarters of the way through they are warned by text and the farmer is asked
to confirm if the produce has gone. The buyer's transport fee stays held for the next driver. It goes
back if the produce is collected another way, if the buyer stops the search, or after two days with
no driver.

Giving a job back is one point, not turning up is two; two points within 30 days stop new job offers
for a week. A reviewer can forgive one where it was not the driver's fault
(`GET /api/admin/driver-strikes`, then `POST /api/admin/driver-strikes/:id/waive`).

## Ratings

Once an order is **received**, its buyer, farmer and driver (if one delivered it) can each rate the
other people on it: `POST /api/deals/:id/ratings {about: farmer|buyer|driver, stars: 1-5, comment?}`.
One rating per person per deal, and it cannot be changed, so a rating always stands for a real
delivered trade. An average is shown only from three ratings (`{average, count}`, average null before
that), so one rating does not make or break someone. It appears as `rating` beside `verification`,
and `GET /api/deals/:id` carries `ratings: {given, canRate}` for the signed-in person.

## Complaints and help

Anyone signed in files a report at `POST /api/cases` (web) or from a phone: **6. Help → 1. Report a
problem** (drivers: **6. Report a problem**). They get a reference like `F2M-C-7KQ4M` by screen and
SMS. Reviewers work them at `/api/admin/cases`: private notes, an answer that is sent to the person,
and the statuses open → in review → escalated → resolved. Resolving needs an answer; a report
untouched for 48 hours shows as overdue; adding to a resolved report reopens it. A report never moves
money: that is what order claims are for.

## Privacy, a copy of data, deletion

`GET /api/public/privacy` is the notice (a plain-language draft: **have a lawyer read it**, and check
the registration duty under the Data Protection Act, 2012 (Act 843) before real users).
Registering on USSD records agreement; the web records it at `POST /api/privacy/consent`.
`GET /api/privacy/export` gives a person their data. Deletion is asked for on the web or on USSD
(**6. Help → 3. Delete my account**) and completed by a reviewer at `/api/admin/deletions` once no
order, payment, claim or report is open. It removes the name, numbers, location, messages and what
they wrote; it keeps orders, payments, the ledger and claims. Two things are **not** done by the app
and are manual: removing the login in Supabase (Authentication → Users), and deleting voice
recordings held by the carrier.

## What this is not

It is not a licensed payment service. Holding customers' money in a F2M account is
the question for the Bank of Ghana and a lawyer (`docs/COSTS.md` §6); keep pilot
amounts small, and keep buyers and farmers informed that payments are made by hand.

## Following a driver

A driver with a smartphone turns on "Share my location" on the driver page and keeps the page open. The buyer and farmer see how far away the driver is and how old the reading is. A distance appears only when the farm or delivery place has been saved from a phone standing there. A basic phone cannot share a position, so ring the driver.

A step a driver taps with no signal is sent when the signal returns and recorded then. Until it arrives, a late-pickup warning can still go out; the release comes hours after the warning, and a reviewer can waive the strike.

## Price guide: what the check found (8 December 2026)

Run on WFP's Ghana file (`npm run prices:check`, 12 months a crop). The newest data in that file is July 2023, so it cannot say what prices are today.

- The estimate was off by 18% for the typical crop; "same as last month" was off by 17%. Maize, millet and sorghum were within 5%; tomato, pepper, plantain, soya and cowpea were off by about 19-25%.
- The seasonal "prices usually rise / fall" line pointed the right way 29 times in 57. That is a coin toss: do not rely on it.
