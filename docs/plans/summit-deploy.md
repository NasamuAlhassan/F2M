# Push and deploy for the summit

Checked 2027-01-02 from this folder only. Vercel, Supabase and the live site
were not opened. Every step below waits for the owner.

## What a push would do

| | Found |
|---|---|
| GitHub repository | Already **public**, default branch `main`, **no licence** |
| Secrets in history | No `.env` file was ever committed; no token, key or database password patterns in any commit (a pattern scan, not a guarantee) |
| How far behind | GitHub `main` is at `d261d48` (November). Local `connect-language-space` is 153 commits ahead and `main` can move to it without a merge |
| Database change | One migration, `0022_grading_sources`: four new empty columns and one index on `gradings`. Nothing deleted or rewritten. Reference data is insert-only |
| Old code, new database | Still works: the old server ignores the new columns, so rolling back the code needs no database rollback |
| Build changes | The server bundle carries the 6 sample photos; web security headers tightened |
| Vercel settings | Not visible here (this folder is not linked). The local list of server setting names dates from 15 Nov and has no `DEMO_MODE` |

**The catch:** Vercel builds every pushed branch. The server's build runs
`db:setup` (migrations), against whatever `DATABASE_URL` that build gets. If
`DATABASE_URL` is ticked for **Preview**, pushing any branch migrates the real
database. With this one migration that is harmless, but it should be known.

## Steps

**1. Owner, in the dashboards (about 10 minutes)**
- Vercel → f2m-server → Settings → Environment Variables: is `DATABASE_URL` on for Preview?
- Vercel → each project → Settings → Git: production branch (expected `main`).
- Supabase → Authentication → Users: how many real people have signed up (step 5 wipes their profiles).
- Supabase → Database → Backups: if nothing can be restored, take a copy first with `pg_dump` and the session pooler address.

**2. Licence.** Choose one; Claude adds the `LICENSE` file. The Space's
non-commercial translation and Hausa models are separate from this repository.

**3. Push** (Claude runs this once the owner says go):
```
full test suite and npm run check
git checkout main
git merge --ff-only connect-language-space
git push origin main connect-language-space
```
Both Vercel projects rebuild `main` for production.

**4. Watch and check**
- Server build log: `[bundle] 6 sample photos copied`, then `[db:setup …] migrations applied`, `reference data in place`, `done`.
- A failed build changes nothing: Vercel keeps serving the old version.
- Then: `/health`, `/api/registries` (13 crops), `/impact`, and the diagnostics call in `docs/HOSTING.md`.

**5. Demo mode** (a separate go-ahead, after step 4 works)
- f2m-server settings: `DEMO_MODE=true` and a `DEMO_PRESENTER_KEY` of 12+ characters.
- `PAYMENT_PROVIDER`, `NOTIFY_PROVIDER`, `VOICE_PROVIDER` unset or `mock`, and `SIMULATOR_ENABLED` unset or `true`, or **the server refuses to start**.
- Redeploy the server, open `/demo/panel`, then **Reset scene** to build the demo world.
- Reset deletes every farmer, buyer, listing, order and profile, real ones included.

  If real people have signed up, the other way: a second free Supabase
  project and a third Vercel project just for the demo. Around an hour of
  setup, and the real site is never touched.

**6. If something goes wrong**
- Code: Vercel → Deployments → the previous production deployment → Instant Rollback.
- Demo mode: remove `DEMO_MODE`, redeploy. What Reset deleted comes back only from the step 1 backup.

**7. After the summit:** `DEMO_MODE` off, redeploy.

## Who does what

| Claude | Owner |
|---|---|
| Tests, licence file, moving `main`, the push (on "go"), reading public pages after | Dashboards, every secret value, the presenter key, the Reset click on the live site |
