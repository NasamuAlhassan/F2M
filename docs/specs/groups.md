# Farmer groups and combined orders

From `docs/VISION.md` 3.2, 3.3 and 7. This is the first version, built for made-up users.

## Rules

- A group never owns produce. A listing, its price, its sale and its payout stay the farmer's.
- A farmer joins only by their own yes, and can leave at any time.
- A farmer agrees to each listing being sold in a combined order. Joining a group is not that agreement.
- A representative can put a member's listing forward. Only the member agrees to it or changes the price.
- A buyer is not charged until they confirm a proposal that meets the minimum they set.
- An aggregator who buys is an ordinary buyer. One who acts for farmers is a group of kind `agent`. It never receives their money, and it cannot put a listing forward to a buyer account with its representative's own number.

## Data (migration 0013)

| Table | Columns |
|---|---|
| `organisations` | `name`, `kind` (`cooperative`, `farmer_group`, `association`, `agent`), `region_code`, `community`, `representative_farmer_id`, `verified_at`, `verified_by`, `closed_at` |
| `organisation_members` | `organisation_id`, `farmer_id`, `status` (`invited`, `active`, `declined`, `left`, `removed`), `invited_at`, `answered_at`, `answer_channel`, `ended_at`. One row per invitation; one open row per farmer and group |
| `demands` (new) | `combined_min_kg` (null = ordinary request), `combined_ready_at`, `combined_confirmed_at` |
| `offers` (new) | `organisation_id`: the group that put this part forward |

There is no separate pool table. **The combined order is the buyer's request, and each part of it is an ordinary offer thread**: one farmer, one listing, its own units and price. After confirmation each part is an ordinary contract with its own payment, pickup, grading, claim, payout and trace.

The representative is a registered farmer (their phone and farmer login). There is one, the person who created the group.

## Flows

**Joining.** Representative invites a registered farmer's number. The farmer gets a text and answers in USSD (home, `9. My groups`) or by API. Until they say yes, the representative sees only the number they typed, never the name. The invitation says who runs the group and that the representative will see their listings and what they sell through the group. However an invitation or membership ends, the same representative cannot invite that farmer again for 7 days, from any of their groups. A representative can send 30 invitations a day.

**Asking for a combined order.** The buyer creates a request with `combinedMinKg`: equal to `quantityKg` for all or nothing, less for a minimum.

**Collecting parts.** Parts come from three places, and one request can mix them (several groups plus single farmers):

1. matching asks farmers whose listings fit (crop, grade, ready date);
2. a representative puts a member's listing forward, at the request's price for its grade;
3. a farmer offers on the request themselves (this is their yes).

An asked farmer says yes, no, or names their own price (which is a yes at that price), by USSD, the app, or a voice call they make (the call says it is a combined order first). A yes sells nothing: the part waits (up to 72 hours, never past the delivery window) and can be taken back. Produce is not reserved. If all of it sells elsewhere the part closes. If only some does, confirming answers `NOT_ENOUGH_LEFT` and the buyer leaves that part out.

**Proposal and confirmation.** When agreed parts reach the minimum, the buyer is told once. They see one proposal with each part, its price and the total, and may decline or counter single parts. Confirming names the parts and the total seen. In one transaction every named part becomes a contract, or none does. Other open parts are closed and the request is complete. A single part cannot be accepted by itself.

**Payment.** One hold per contract, started together, using the existing code. No pickup on any part while another part's payment is unsettled. A part not paid for within 48 hours of confirming (or by the end of the delivery window if sooner, but never less than 6 hours) is cancelled, even if its hold is still waiting. If the parts that were paid, or still may be, fall below the minimum, everything not yet handed over is cancelled and refunded in the same step, without counting against those farmers' history. While a part is unpaid no driver is treated as a no-show, and the paid farmers' day of grace for pickup counts from when the last payment was settled.

Deleting a farmer account closes the groups it runs and leaves the others. A data copy lists every group the person has run and every invitation, however it ended.

After payment each part runs on its own. A farmer who later fails to hand over, or whose produce is rejected at grading, is refunded for that part only.

## API

All under the existing login. Money is integer pesewas, times are epoch milliseconds. Errors are `{ error: { code, message } }`; `message` is plain English that can be shown.

### Buyer

| Call | Notes |
|---|---|
| `POST /api/demands` | New optional `combinedMinKg` (above 0, at most the quantity; else 400 `INVALID_MINIMUM`). With `unitCode` and `unitQty`, work the minimum out in kg from the unit's weight. |
| `GET /api/demands`, `GET /api/demands/:id` | The demand now carries `combinedMinKg`, `combinedReadyAt`, `combinedConfirmedAt`. |
| `GET /api/demands/:id/combined` | `{ proposal }`. 409 `NOT_COMBINED` for an ordinary request. |
| `POST /api/demands/:id/combined/confirm` | Body `{ offerIds, total }`: the agreed parts shown and chosen, and the sum of their `total` (without the fee). Returns `{ proposal }`. 409 `NOT_COMPLETE`, `STATE_CHANGED`, `NOT_ENOUGH_LEFT`, `LOT_CLOSED`, `ALREADY_CONFIRMED`, `REQUEST_CLOSED`. On any 409, load the proposal again. |
| `/api/offers/:id/counter`, `/reject` | Single parts, as for any offer. `/accept` answers 409 `COMBINED_ORDER`. |
| `/api/demands/:id/withdraw` | Unchanged. Closes every part. |

```
proposal: { demandId, quantityKg, minKg, agreedKg, askedKg, complete, confirmedAt,
            total, platformFee, buyerPays, parts: [part] }
part:     { offerId, status: 'asked' | 'agreed' | 'ordered', farmerName, regionName, community,
            group: { id, name, kind, verified } | null, units, unitName, kg, pricePerUnit, total,
            grade, qualityDeclared, readyDate, expiresAt, contractId, contractState }
```

`agreedKg` and `total` count agreed parts, and ordered parts after confirmation. `complete` means they reach `minKg`. If the order is later cancelled for non-payment the demand's `status` is `cancelled` and each part's `contractState` says what happened.

### Farmer (member or representative)

| Call | Returns |
|---|---|
| `GET /api/farmer/groups` | `{ groups: [summary] }`, invitations first |
| `POST /api/farmer/groups` `{ name, kind, regionCode?, community? }` | 201, group view. Name 3 to 60 characters; at most 3 open groups per person (`TOO_MANY_GROUPS`) |
| `GET /api/farmer/groups/:id` | group view; 404 for anyone not invited, in it or running it |
| `POST /api/farmer/groups/:id/invites` `{ phone }` | 201, group view. `NOT_REGISTERED` (404), `OWN_NUMBER`, `ALREADY_INVITED`, `DECLINED_RECENTLY`, `ASKED_RECENTLY`, `TOO_MANY_INVITES` (50 unanswered, or 30 sent in a day) |
| `POST /api/farmer/groups/:id/answer` `{ join }` | `{ groups }` |
| `POST /api/farmer/groups/:id/leave` | `{ groups }`. The representative gets 409 `REPRESENTATIVE` |
| `DELETE /api/farmer/groups/:id/members/:memberId` | group view. Also takes back an unanswered invitation |
| `POST /api/farmer/groups/:id/close` | `{ groups }` |
| `GET /api/farmer/groups/:id/requests` | `{ requests: [request] }`, representative only |
| `POST /api/farmer/groups/:id/requests/:demandId/parts` `{ lotId, units }` | 201 `{ part: { offerId, status: 'asked', current: { units, pricePerUnit, total, by, at } } }`. `NOT_A_MEMBER`, `LOT_CLOSED`, `DOES_NOT_FIT`, `OFFER_EXISTS`, `ALREADY_ANSWERED`, `MORE_THAN_NEEDED`, `REQUEST_CLOSED`, `INVALID_UNITS`, `OWN_ORDER` |
| `POST /api/farmer/offers/:id/accept` | On a combined part: `{ offer, contract: null }` |
| `GET /api/farmer/requests` | Each item now has `combined: boolean` |

```
summary:    { id, name, kind, regionName, community, verified, representative: { name, phone },
              role: 'representative' | 'member', status: 'invited' | 'active' }
group view: { group: summary,
              members: [{ memberId, farmerId, name, phone, status: 'invited' | 'active', joinedAt }],
              parts: [{ offerId, demandId, farmerName, buyerName, commodityCode, units, unitName, kg,
                        pricePerUnit, total, status, contractId, contractState, paidOut }] }
request:    { demandId, buyerName, commodityCode, commodityName, quantityKg, remainingKg, minKg,
              pricePerKg, windowEnd,
              listings: [{ lotId, lotCode, farmerName, maxUnits, alreadyAsked, unitName, kgPerUnit, grade }] }
```

- `members` is empty for anyone but the representative. `farmerId` and `name` are null until the farmer says yes.
- Part `status`: `asked`, `agreed`, `ordered`, `rejected`, `withdrawn`, `expired`.
- `alreadyAsked: true` means matching has asked that farmer and they have not answered. Posting the part puts the group's name on that ask; `units` is then ignored.
- `remainingKg` can be 0 while such listings remain.

### Reviewer

`GET /api/admin/groups` returns `{ groups: [{ id, name, kind, regionName, community, representative, members, verifiedAt, createdAt }] }`. `POST /api/admin/groups/:id/verify` marks one verified and returns the same list.

## What the web needs to do

- Request form: a "one combined order" choice with a minimum (default: all of it).
- Request page: for a combined request, show the proposal and one confirm button, and hide per-offer accept (`offer.combined` is set).
- Offer thread (`offer.combined: { minKg, confirmed } | null` and `offer.group` are new):
  - farmer's turn on a combined part: say it is sold only if the whole order is confirmed, before the yes or counter buttons;
  - after a yes (`contract: null`) or a counter, say "Your yes is noted, nothing is sold yet", not "You have a deal";
  - history has a new action, `agree`.
- Farmer pages for groups: invitations (show who runs it and that they will see your listings), my groups, and the representative's screens above.
- Order page: pickup can answer 409 `COMBINED_NOT_PAID` until every part is paid for.

## Deferred

- Creating or running a group on a basic phone (USSD covers joining, leaving and yes or no).
- Calling farmers about a combined part. No automatic call is placed for these asks; a farmer who calls in can answer.
- Collective listings that buyers browse without having posted a request.
- More than one representative, changing representative, assisted answers on a member's behalf.
- Agent or group commission, and any money to a group.
- One shared truck and collection point (transport is still one job per contract).
- One MoMo payment for the whole order (the buyer approves one per part).
- Variety compatibility (no variety in the data yet).
- Inviting a number that has not registered.
