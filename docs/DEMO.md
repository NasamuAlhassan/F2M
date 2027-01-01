# Running a live demo

The whole system on several devices, with the carrier (Africa's Talking) simulated
and everything else real: the hosted website and server, the database, speech and
translation through the Tekyerema language Space, photo grading, and the AI assist.

## Who holds what

Each phone number holds **one role**, the same on the website and on the phone
(D-021). Give every person in the demo their own number.

| Person | Device | Opens | Number |
|---|---|---|---|
| Farmer 1 (basic phone) | laptop or phone browser | `farm-2-market.vercel.app/phone?as=farmer` | `+233201234567` (the simulator's default) |
| Farmer 2 (basic phone) | another browser | `/phone?as=farmer`, then change the SIM number | `+233201234568` |
| Driver (basic phone) | another browser | `/phone?as=driver` | `+233541234567` (the default) |
| Buyer(s) | any browser | `farm-2-market.vercel.app/login` → Buyer | your own real numbers |
| Driver or farmer with a smartphone | any browser | `/login` → Driver or Farmer | a number not used above |

The simulator remembers its SIM number per browser, so each device keeps its own.
Any number works; nothing is texted to it. The two testers,
`/ussd-tester.html` and `/ivr-tester.html`, show the raw carrier traffic if you
want to explain what a real phone would see.

## Demo mode and the presenter panel

Turn on demo mode on the server first (`DEMO_MODE=true` and a `DEMO_PRESENTER_KEY`,
docs/HOSTING.md). Every page then shows a green **Simulation** bar, payments and
messages go out straight after each step, and trades stay out of the real price board.

The presenter opens `/demo/panel` on their own laptop or phone and types the key once
(kept for that tab only). It has:

| Button | Does |
|---|---|
| **Warm up** | wakes the voice and language Space, the AI assist and photo grading, and shows a light for each: green ready, gold slow, red down, grey a stand-in. It runs once when the panel opens. |
| **Run sweep now** | does all background work at once: offer expiry, payments, messages. |
| **Skip ahead** (on an order) | moves that order's own clock to now (offer expiry, dispute window, 24-hour receipt window or claim answer time) and runs the sweep. Other orders are not touched. |
| **A / B / C / Reject** (on an order waiting for the inspector) | the simulated inspector's grade. Every dispute books an independent inspector whose grade is final (D-070), and nobody can be sent to a farm on stage, so the presenter chooses the grade for a made-up "Demo Inspector". It counts exactly like a real inspector's report: a pass continues the sale, a Reject refunds the buyer what is still held and the farmer keeps any advance. Reject asks first. **Skip ahead** cannot grade a disputed order: a person has to. |
| **Reset scene** | deletes every person, listing, order, payment and message and starts fresh. Crops, regions and published prices stay. **On the hosted site this removes real sign-ups too.** |

## Guests: looking around without an account

In demo mode the sign-in page and the landing page show **Look around as a buyer / farmer /
driver**. One press makes a made-up person just for that visitor: a buyer in Kumasi; a farmer with one
listing of their own crop and amount (maize, groundnut or cowpea: a demo buyer's standing request
bids on it within a second); or a driver with a van.
No phone number or password is asked for. Judges with a link can start here.

- The guest has a number in the demo world's fake range (`+233 60 555 4000` to `9999`),
  never a real one, and the Simulation bar says "You: Guest buyer 1234".
- The session is signed by the server and lasts **two hours**. After that the sweep removes the
  guest with everything they did. Listings and requests of the demo world get their kilos back.
  **Reset scene** removes guests too.
- A guest can act only as themselves: no reviewer, inspector or price-reporter desks.
- Each address may start 30 guests in 10 minutes, and at most 200 guests exist at once. A booth's
  visitors share the venue Wi-Fi, and visitors through the hosted web may all reach the server as
  one address (the web's proxy), so 30 is sized for a queue of people, not one person.
- With demo mode off, the buttons are hidden, the server refuses to make guests (404) and any
  guest session stops working (401).

## The demo world: languages and photos

**Reset scene** fills the stage with made-up farmers, buyers and drivers (`apps/server/src/demo/`).

- **Languages.** Each farmer has the language people around their town would choose: Twi in the
  Akan regions, Ewe in Volta and Oti, Dagbani in Northern and North East, Kusaal around Bawku, Hausa
  in a few northern towns, English here and there. `/impact` counts all six. Their texts and calls
  use it where a reviewed translation exists and English where not. Nobody's words are made up: the
  world holds no spoken listing and no transcript. Signing in as a Twi farmer on a fresh browser
  switches the screens to Twi only if Twi is live (`I18N_DRAFT_LOCALES_LIVE` or a reviewed catalog).
- **Photos.** The maize, tomato, yam, rice and onion listings show real photos from Wikimedia
  Commons, each with its credit ("Photo: author · CC BY-SA 4.0", linked to its page). They are
  listing photos only: no seeded listing has an AI grade.
- **Use a sample photo** (demo mode only). On an order's pickup step, next to **Add a photo**, it
  opens the six photos (five from Ghana, one sprouting onion from Norway). The one picked goes up
  like a camera photo and **Check quality** grades it live with whichever grader is configured.
  The same sample graded again in one scene reuses its first reading, dated. Credits and licence:
  `apps/web/public/images/commons/CREDITS.md`.

## The stage view (projector)

`/demo/stage`, same presenter key as the panel. The left half is the farmer's Demo phone, the
right half the buyer's own pages (market, offer, deal), both shown large. Pages on the stage
refresh every **2 seconds**. On top is a caption for the audience, "1 · Farmer lists by phone" to
"6 · Delivered and paid". It moves forward by itself when the buyer opens a listing, makes an
offer, or the order moves on. **← →** or a clicker's page keys move it by hand. **Start over**
reloads both halves and goes back to step 1.

The buyer half shows whoever is signed in on that browser. Sign the buyer in first, or press
**Look around as a buyer** in it. The sun/moon button sets light or dark for the whole screen.

The Demo phone's ringer starts off on stage (the **Ringer** button is at the top). While it is off,
a call is held silently: no incoming-call screen, the green key stays **Dial**, and a small "Missed
call from Farm to Market" line appears under the number until the menu is opened. The call ends
unanswered, as any unanswered call does: the server tries once more and the text goes out as usual.
Turning the ringer on makes calls ring again, a call still live included. Everywhere else the phone
rings as before, muted or not.

## Before you start (10 minutes ahead)

1. **Wake the models.** Open `/demo/panel` and wait for three green lights (press
   **Warm up** again if one is gold). Without the panel: open `/phone?as=farmer`, tap
   **Call the voice line**, and answer one question by speaking. The first call in
   each language loads a model and can take a while; after that it answers in a
   second or two.
2. **Use Chrome or Edge**, and allow the microphone when asked.
3. Sign every web account in once, so nobody types passwords on camera.

## A full run

1. **Farmer lists** on the basic phone: dial the menu (choose a language, register,
   then list), or **Call the voice line**, choose to sell, and say it after the beep
   ("I have ten bags of maize, ready next week"). The call reads the listing back;
   press **1** to publish.
2. **Buyer finds it**: Market on the website, then make an offer. Or post a
   request under Orders and let the matching alert farmers.
3. **Farmer answers** on the phone: the offer arrives as an SMS and a call in the
   simulator's Messages; accept on the keypad.
4. **A driver takes the job**: on the basic phone (SMS and menu) or on the
   website's Jobs page. Pickup pays the farmer the **30% advance**.
5. **Delivery**: the driver marks it delivered; the buyer confirms receipt on the
   deal page (the rest is paid), or files a claim.
6. Follow it all on the **deal page** (`/deals/...`), which every party sees.

Outside demo mode, background work (offer expiry, messages, payment checks) runs
every 20–60 seconds; in demo mode payments and messages go out within a few seconds
of each step. Pages refresh on their own, so allow a moment between steps.

**Skipping time:** use **Skip ahead** on the order in the presenter panel, for example
past the 24-hour receipt window. Settling a claim stays the reviewer's job
(`/api/admin/claims`); in the simulator `POST /api/dev/claims/:id/resolve` does it,
with the presenter key in demo mode.

## What is real and what is simulated

| Part | In the demo |
|---|---|
| Website, server, database, logins | real (Vercel + Supabase) |
| Speech recognition, translation, spoken prompts | real: the Tekyerema Space. English is the strongest; the other languages work and improve as the models are fine-tuned |
| Photo grading | real: an open vision model (Qwen) on Groq |
| AI assist (filling gaps in a spoken listing, reading a buyer's request) | real: an open model on Groq |
| SMS and calls | simulated: they appear in the phone simulator, not on real phones |
| Payments (mobile money) | simulated: the ledger is real, no money moves |

When Africa's Talking is paid for, the carrier part becomes real by setting
`NOTIFY_PROVIDER=at`, `VOICE_PROVIDER=at`, the AT keys and a shortcode on the
server, and pointing AT's callbacks at the server. Nothing else changes.

## If something goes wrong

Note the time and what was pressed. The server's logs (Vercel, project
f2m-server, Logs) show every request, and Claude can read them.
