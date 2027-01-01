# Stage day: checklist and rehearsal log

For the live pitch in [pitch.md](pitch.md). Showcase on 27 April 2027 per the official site; an earlier press release said 30 to 31 March, so confirm the date with the organisers ([docs/plans/summit.md](../plans/summit.md)). How demo mode and the presenter panel work: [docs/DEMO.md](../DEMO.md) and [docs/HOSTING.md](../HOSTING.md), "Demo mode".

**Roles.** Speaker: talks and faces the judges. Operator: drives the stage view on the laptop and holds the presenter panel on their own phone. If there is one person, they do both, and the demo table in the pitch is the script.

## Once, in the weeks before

- [ ] Confirm the showcase date, slot time, room, projector connection (HDMI or USB-C) and whether we may use our own hotspot.
- [ ] Push the code judges will read. The price evaluation (`17a2ede` and after) and `docs/summit/` are not on GitHub yet; the public repository must have them before the abstract goes in on 29 March.
- [ ] Decide a licence for the repository (none is set today). Owner's decision.
- [ ] Demo mode on the hosted server: `DEMO_MODE=true` and a `DEMO_PRESENTER_KEY` of 12 or more characters ([docs/HOSTING.md](../HOSTING.md)). [to confirm: is it on today?]
- [ ] `HF_TOKEN` set on the server, so speech Space calls count against our account's GPU quota and the second grading model can run (D-068).
- [ ] A daily outside request to `https://f2m-server.vercel.app/health`, so the Supabase free plan never sees 7 idle days. The every-minute sweep should keep it awake too; the outside check is the backup.
- [ ] Record the fallback clips on the hosted site in demo mode, at 1080p, with sound. Keep them on the laptop, not online:
  - Clip A: farmer lists maize on the Demo phone menu
  - Clip B: buyer's request box filling its chips
  - Clip C: the buyer's full record: goods collected, **I have received the goods**, money held back at zero
  - Clip D: the whole sale in one take, from listing to goods received
  - Clip E: a photo graded by the real model, with its name and reasons
- [ ] Copy the six Wikimedia photos from `data/photos-commons/` to the laptop's desktop, with their credits ([docs/plans/summit.md](../plans/summit.md)).
- [ ] Print the poster ([poster.md](poster.md)) and scan both QR codes with two different phones.
- [ ] Check that `npm run sim` starts on the laptop with the network off (local copy at `http://localhost:5273`, made-up people). [to confirm in rehearsal]
- [ ] Run the whole sale once on `/demo/stage`: list on the phone, **Make an offer**, accept with 1, then on the buyer's full record **Confirm goods collected**, **Add a photo**, **Check quality with AI**, **Skip ahead** on that order in the panel, **I have received the goods**.
- [ ] **Skip ahead** is a required step when the buyer collects. The farmer has 10 minutes to question the grade, and **I have received the goods** waits for that.
- [ ] A new maize listing gets the demo feed mill's offer within a second, every time (its standing request). Plan for it: practise picking the guest buyer's offer in **My offers** on the menu.
- [ ] Each offer also calls the farmer. On stage, with the ringer off, the phone holds the call silently: no call screen, only a small "Missed call from Farm to Market" line under the number. Practise opening the menu straight away; the line clears when you dial.
- [ ] The stage farmer is Kofi Boateng Asare, Techiman, +233 60 555 1005. There is no northern maize farmer in the small world. Ama Serwaa Boakye, Ejura, +233 60 555 1001, is the spare; her phone speaks Twi.
- [ ] Kofi's phone speaks English by default, so no unreviewed machine Twi shows by surprise. The other farmers keep their regions' languages. To show the switch live: dial, 7 (Language), 2 (Twi). Dial, 7, 1 goes back to English. A reset puts him back in English.

## The day before

- [ ] Two full timed run-throughs, standing, with the clicker. Aim for 11 minutes. Log both below.
- [ ] Grade one photo live: the grade must name `qwen/qwen3.8-27b`. If Groq has renamed or dropped the preview model, change `GRADING_MODEL` today, not tomorrow, and re-grade.
- [ ] Make the voice line answer once in English and once in Twi, to load both models.
- [ ] `/health` answers. The presenter panel and `/demo/stage` open with the key.
- [ ] Re-record any clip whose screen no longer matches the site.
- [ ] Laptop: Chrome or Edge, microphone allowed for the site, notifications off, sleep off, battery full, charger packed.
- [ ] Do not plan on a real buyer account for the stage: **Reset scene** deletes real sign-ups. The stage buyer is a guest made after the reset (below), so no password is typed on screen.
- [ ] Phone hotspot charged, with data. A second cable or adapter for the projector.
- [ ] Print this checklist and the judges' questions from [pitch.md](pitch.md).

## One hour before

- [ ] Join the venue Wi-Fi and the hotspot. Load the site on both. Pick the faster one; keep the other ready.
- [ ] Open `/health`. Then open `/demo/panel` on the operator's phone, type the key, and press **Warm up**. Wait for three green lights: **Voice & languages**, **AI assist**, **Photo grading**. Gold means slow: press again. Red or grey: note which one and use its fallback on stage.
- [ ] **Reset scene** about 30 minutes before the slot. It deletes every person, listing, order and grade on the hosted site, real sign-ups and guests too, then fills the small demo world (10 farmers, 4 drivers, orders at every stage).
- [ ] Open `/demo/stage` on the laptop and type the key **before the projector is connected**. In the right half press **Look around as a buyer** (the guest lasts two hours, so do it after the reset). In the left half set the Demo phone's SIM to Kofi's number. The caption follows only the sale between this phone's farmer and this guest buyer.
- [ ] Run one practice sale on the stage with the stage maize photo. Its real reading is then stored and reused, named and dated, if the model is slow on stage. A reset deletes it, so do this after the last reset. Then press **Start over** on the stage.
- [ ] The deal page opens only for that deal's buyer, farmer or driver, so the demo uses the guest buyer's own live order, not seeded ones.

## Ten minutes before

- [ ] Press **Warm up** again. Three green lights.
- [ ] On the laptop: `/demo/stage`, full screen, caption on "1 · Farmer lists by phone". On the operator's phone: the presenter panel.
- [ ] The **Simulation** bar shows across the top of the stage.
- [ ] The Demo phone's ringer is off: it starts off on stage, with the **Ringer** button at the top. Leave it off. Calls from the demo world's past never ring.
- [ ] The stage maize photo is on the laptop's desktop, ready for **Add a photo**.
- [ ] Laptop sound on and loud enough for the read-back. Do not disturb on. Other apps closed.
- [ ] Clip player open on clip D, paused, one click away.
- [ ] A phone timer ready for the speaker.

## On stage

- [ ] Start the timer at the first word.
- [ ] Say "made-up people, no real money" on slide 3, before the demo.
- [ ] Never wait in silence. If a screen is slow, keep talking for 5 seconds, then use the fallback.
- [ ] When a clip plays, say "this is a recording from [date]".
- [ ] Never show the presenter key, a `.env` file or the Vercel dashboard on the projector. The panel stays on the operator's phone.
- [ ] At 10 minutes, whatever slide you are on, move to slide 9 and the ask.

## If something fails

| What happens | Do | Say |
|---|---|---|
| Site will not load | Switch network. Still nothing: clip D | "The venue network is down, so here is a recording from [date]." |
| Menu screen slow | Press once more, keep talking. After 5 s: clip A | "The phone network is simulated; here is the same step recorded." |
| Request parts slow | The rules fill their parts anyway; type the rest | "The rules read it without the AI. The AI only fills gaps." |
| Match missing | Skip the **Why this farmer** card | None needed |
| Offer SMS late | **Run sweep now** on the panel | "Texts go out every few seconds in demo mode." |
| The phone shows an incoming call | The ringer is on. Press **Reject**, then turn the **Ringer** off; the offer waits in **My offers** and in Messages | None needed |
| Feed mill's offer accepted by mistake | List again and repeat the offer; else clip D (only the guest buyer's own deal opens on stage) | "A standing request matched her listing too." |
| **I have received the goods** still missing after **Skip ahead** | **Run sweep now**; else clip C | None needed |
| Stage stuck or key refused | **Start over**; else separate tabs (Demo phone, buyer's Market); else clip D | None needed |
| Grade slow | Wait for the reused real reading (named and dated) | "It read this photo earlier today; it says so." |
| Button says **Check quality (stand-in grader)**, or the grade is amber | Show it. The stand-in never rejects, so the sale goes on | "This is the honest failure. It says it did not read the photo, and real money refuses it." |
| Voice line silent for 20 s | Hang up, list on the keypad | "After two misses it moves to keys anyway. That is the design." |
| Projector fails | Turn the laptop to the judges; use the printed poster | "Let me show you on the laptop." |
| Over time | Skip to slide 9 | "Let me go to what we need." |

## Known risks

From [docs/plans/summit.md](../plans/summit.md), [docs/HOSTING.md](../HOSTING.md) and [docs/DECISIONS.md](../DECISIONS.md) (D-045, D-059, D-068).

| Risk | Prevent | Check on the day | If it happens |
|---|---|---|---|
| Supabase free plan pauses after 7 days with no database activity | Daily outside request to `/health`; the minute sweep | `/health` one hour before | Restore the project from the Supabase dashboard; meanwhile clip D |
| Speech Space asleep (it sleeps after about 2 days idle; English hearing took 33 s cold) or out of free GPU quota | `HF_TOKEN` on the server; voice calls the day before; Warm up twice | Green light for **Voice & languages** | Keypad listing; skip the voice beat |
| Groq's vision model (`qwen/qwen3.8-27b`) is a preview and may change or vanish | Grade a photo the day before; the second real model via Hugging Face | Green light for **Photo grading** | Reused real reading; else the amber stand-in, said out loud |
| The Hugging Face free allowance runs out (it did once, in November 2026) | Check the account's usage the day before | Warm-up light | As above |
| Venue Wi-Fi slow or blocked | Own hotspot; test both networks | Load the site on both | Clips; then `npm run sim` on the laptop |
| Reset scene wipes everything, real sign-ups, guests and stored grades included | Reset about 30 minutes before, once; then the guest buyer and the practice sale | The panel's order list is full | Without a reset, the live sale still works with a fresh guest buyer |
| The guest buyer expires after two hours | Make the guest after the reset | The right half still shows the buyer's pages | **Look around as a buyer** again in the right half |
| Presenter key seen or lost | Type it off the projector; it stays in that tab only | Panel opens | Retype in a new tab, off the projector |
| Pages outside the stage re-check only every 20 to 60 seconds | Run the demo on the stage (2-second refresh) | | Refresh by hand |
| Booth visitors using the same site during the pitch | Kiosk mode at the booth (`/phone?kiosk=1`) gives each visitor their own SIM | | No effect on our live sale |

**After the summit:** set `DEMO_MODE=false` and redeploy ([docs/HOSTING.md](../HOSTING.md)).

## Rehearsal log

Fill one row for every practice run. Aim: three clean runs in a row under 12 minutes before the day.

| Date | Who | Network | Total time | What broke | Fix | Fixed? |
|---|---|---|---|---|---|---|
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
