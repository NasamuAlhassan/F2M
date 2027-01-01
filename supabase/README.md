# Supabase setup

Supabase handles **logins only**: phone number + password, for farmers,
buyers and drivers alike. Everything else about a person (their role, region,
listings, offers and money) lives in F2M's own server database. The server
checks each Supabase login and links it to that person's F2M record.

Signup is **open**: any phone number can create an account (D-062). Until an
SMS sender ID is approved for Ghana, no confirmation code can be texted, so
**nothing proves a person owns the number they type**. A new login is linked to
whatever F2M record already holds that number, so anyone who knows a farmer's
number could open the farmer's account first. Before real people or real money,
turn invite-only back on (sections 1, 2 and 4), or turn on SMS confirmation.

## 1. Invite-only (optional): run the SQL

Dashboard → **SQL Editor** → paste the contents of
[`migrations/0001_invite_only_signup.sql`](migrations/0001_invite_only_signup.sql)
→ **Run**. It is safe to run more than once. It creates:

- `signup_invites`, the list of phone numbers allowed to sign up. The browser
  can't read or change it, only the auth server and you can.
- `hook_invite_only_signup`, the check Supabase runs before creating any
  account.

It also removes the earlier `profiles` design if it was ever run, because that
design's signup trigger would reject phone signups.

## 2. Invite-only (optional): turn the check on

Dashboard → **Authentication → Hooks** → **Before User Created** → choose
**Postgres** → schema `public` → function `hook_invite_only_signup` → enable
and save. Disabling this hook opens signup to any number again; the function and
the invite list stay in place.

## 3. Turn on phone + password sign-in

Supabase won't switch on phone sign-in until it knows how to send an SMS,
and F2M can't send one until the sender ID is approved. A stand-in hook
fills that gap:

1. **SQL Editor** → paste
   [`migrations/0002_send_sms_hook.sql`](migrations/0002_send_sms_hook.sql) →
   **Run**.
2. **Authentication → Hooks → Send SMS** → choose **Postgres** → schema
   `public` → function `hook_send_sms_unavailable` → enable and save.
3. **Authentication → Sign In / Providers**: **Allow new users to sign up**: on.
4. **Authentication → Sign In / Providers → Phone**:
   - **Enable phone provider**: on.
   - **Confirm phone**: off, until the SMS sender ID is approved. With it on,
     every signup waits for a text that can't arrive yet.

The hook sends nothing. Anything that would text a code, like a password
reset, gets the message "SMS is not available on F2M yet" instead of a code
that never arrives. Sign-up and sign-in with a password don't use SMS at all.

## 4. Invite-only (optional): invite your numbers

In the SQL Editor:

```sql
insert into public.signup_invites (phone, note) values
  ('233XXXXXXXXX', 'me — farmer'),
  ('233XXXXXXXXX', 'me — buyer'),
  ('233XXXXXXXXX', 'friend — driver')
on conflict (phone) do nothing;
```

Write numbers as `233` followed by 9 digits, with no plus and no spaces. One
role per phone number, the same rule USSD uses.

## 5. Lock phone numbers

**SQL Editor** → paste
[`migrations/0004_no_phone_change.sql`](migrations/0004_no_phone_change.sql) →
**Run**. While **Confirm phone** is off nothing proves a new number, so a login's
number must not change.

## 6. Name the reviewers

Reviewers sign up like anyone else. Then
**Authentication → Users**, copy each reviewer's **UID**, and set it on the
server:

```bash
ADMIN_USER_IDS=<uid>,<uid>
```

## Keys

`.env` at the repo root needs the **Project URL** and the **publishable** (or
legacy anon) key:

```bash
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<publishable or anon key>
```

The `service_role` / secret key bypasses every protection above. F2M's server
needs it for one thing: uploading photos and recordings to Storage
(`STORAGE_PROVIDER=supabase`, `SUPABASE_SERVICE_ROLE_KEY`). Set it only on the
server project, never in the web project, and never under a `VITE_` name: those
are built into the pages anyone can download.

## Later, when SMS works

Once the sender ID is approved, turn **Confirm phone** back on and connect
SMS through a Send SMS Hook to Africa's Talking. Signup can then stay open,
because each new login has to receive a code on the number it claims. Logins
made before that were never checked, so review them.
