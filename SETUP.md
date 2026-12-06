# Aristocut accounts + loyalty: free setup

Everything below runs on free plans, with no card required: **Supabase Free** (database, sign-in,
Row Level Security), **Brevo Free** (sign-in emails, 300 per day), **Google Cloud** (Sign in
with Google, no billing account) and **GitHub** (Pages hosting plus a weekly keep-alive). The
site stays static on GitHub Pages. There is no SMS anywhere and no Sign in with Apple.

Budget about 45 minutes. Do the steps in order. Keep every password and secret in your password
manager. **Only two values end up in this repository**: the Supabase project URL and the public
anon/publishable key, both in `dist/config.js`.

---

## 1. Supabase project (≈10 min)

1. Go to <https://supabase.com> → **Start your project** → sign in with GitHub.
2. **New project**
   - Organization: your personal one (Free plan)
   - Name: `aristocut`
   - Database password: **Generate**, then save it in your password manager
   - Region: **Central EU (Frankfurt)**. The privacy notice says the data is stored in the EU.
   - Plan: **Free**
3. Wait until the project finishes setting up (≈2 min).

### Run the SQL
1. Left menu → **SQL Editor** → **New query**.
2. Paste the whole of `supabase/migrations/20261205000001_loyalty_schema.sql` → **Run**. It should end with “Success. No rows returned”.
3. Left menu → **Database → Extensions** (or **Integrations → Cron**) → enable **pg_cron**.
4. New query → paste `supabase/migrations/20261205000002_retention_cron.sql` → **Run**.
   This schedules the monthly job that deletes accounts 12 months after the last visit.

### Copy the two public values
**Project Settings → API Keys** (or **Data API**):
- **Project URL**, e.g. `https://abcdefghijklmnop.supabase.co`
- **anon public** key (legacy, starts with `eyJ…`) **or** the **publishable** key (`sb_publishable_…`)

Put both into `dist/config.js`:
```js
supabaseUrl: 'https://abcdefghijklmnop.supabase.co',
supabaseAnonKey: 'sb_publishable_…',
```
⚠️ Never paste the **service_role** / **secret** key anywhere in this repo.

## 2. Sign-in settings in Supabase (≈5 min)

**Authentication → Sign In / Providers → Email**
- Enable Email provider: **on**
- Confirm email: **on**
- Email OTP length: **6**
- Email OTP expiration: **600** seconds

**Authentication → URL Configuration**
- Site URL: `https://rlvphotoart.github.io/aristocut-site/cont.html`
- Redirect URLs: add both
  - `https://rlvphotoart.github.io/aristocut-site/cont.html`
  - `https://rlvphotoart.github.io/aristocut-site/staff.html`

**Authentication → Emails → Templates**: the site signs people in with a **code**, not a link.
Replace the body of both **Confirm signup** and **Magic Link** with:

Subject: `Codul tău Aristocut: {{ .Token }}`
```html
<p>Salut,</p>
<p>Codul tău pentru contul Aristocut este:</p>
<p style="font-size:28px;font-weight:600;letter-spacing:6px">{{ .Token }}</p>
<p>Codul expiră în 10 minute. Dacă nu l-ai cerut tu, ignoră acest email.</p>
<p>Aristocut Barbershop · Strada Nițu Vasile nr. 67, București</p>
```

## 3. Brevo for the sign-in emails (≈10 min)

Supabase's built-in mailer only allows a couple of emails per hour, so real clients need Brevo's free SMTP (300 emails/day).

1. Sign up at <https://www.brevo.com> → choose the **Free** plan. You don't need a card.
2. **Senders, Domains & Dedicated IPs → Senders → Add a sender**: name `Aristocut`, plus an email address you can open. Click the verification link Brevo sends you.
   - Best: an address on a domain you own, then also **Domains → Authenticate** (adds DKIM/DMARC DNS records). Without your own domain, a Gmail sender often lands in Spam.
3. **SMTP & API → SMTP** tab → **Generate a new SMTP key** → name it `supabase` → copy it now (it's shown once).
   Note the **SMTP server** `smtp-relay.brevo.com`, **port** `587` and the **login** shown on that page.
4. In Supabase: **Authentication → Emails → SMTP Settings → Enable custom SMTP**
   - Sender email: the sender verified in step 2
   - Sender name: `Aristocut`
   - Host: `smtp-relay.brevo.com` · Port: `587`
   - Username: the Brevo SMTP **login** · Password: the SMTP **key**
   - Minimum interval between emails: `60` seconds
5. **Authentication → Rate Limits** → emails sent per hour: `100` (stays under Brevo's 300/day).

## 4. Sign in with Google (≈10 min, optional but recommended)

1. <https://console.cloud.google.com> → project picker → **New project** → `Aristocut`. You don't need a billing account.
2. **APIs & Services → OAuth consent screen** (Google Auth Platform):
   - **Branding**: App name `Aristocut`, User support email: yours, Developer contact: yours. **Leave the logo empty**, because a logo triggers Google's brand verification.
   - **Audience**: User type **External** → after saving, click **Publish app** → *In production*. Apps that only use email/profile need no review; in *Testing* mode only listed test users could sign in.
   - **Data access**: keep the defaults (`openid`, `email`, `profile`). Don't add any other scopes.
3. **Clients → Create client** → Application type **Web application** → name `Aristocut web`
   - Authorized JavaScript origins: `https://rlvphotoart.github.io`
   - Authorized redirect URIs: `https://<your-project-ref>.supabase.co/auth/v1/callback`
   (Supabase shows the exact callback URL in its Google provider panel.)
   - Create → copy **Client ID** and **Client secret**.
4. Supabase → **Authentication → Sign In / Providers → Google** → enable → paste Client ID and Client secret → Save.
   The secret lives only in Supabase, never in this repo.

## 5. Give the barbers staff access (≈2 min)

1. Each barber opens `https://rlvphotoart.github.io/aristocut-site/cont.html` once and signs in (email code or Google), then ticks the consent box.
2. Supabase → **SQL Editor**:
   ```sql
   update public.profiles set role = 'staff'
   where email in ('daniel@…', 'bogdan@…', 'cristian@…');
   ```
3. They now use `https://rlvphotoart.github.io/aristocut-site/staff.html` (also `/staff`).
   To remove access: `update public.profiles set role = 'client' where email = '…';`

The camera scanner needs **Chrome on Android** (or Chrome on a laptop). On iPhone Safari the camera can't read QR codes in the browser, so the barber types the 6-character code shown under the client's QR instead.

## 6. Keep the free project awake (≈2 min)

Free Supabase projects pause after 7 days without traffic. `.github/workflows/supabase-keepalive.yml` pings the database every Monday.

GitHub repo → **Settings → Secrets and variables → Actions → New repository secret**:
- `SUPABASE_URL` = the Project URL
- `SUPABASE_ANON_KEY` = the same public key as in `dist/config.js`

Then **Actions → Supabase keep-alive → Run workflow** once to check that it goes green. Scheduled workflows only run from the default branch, so this starts after the PR is merged.

## 7. Before going live

- [ ] Fill in the operator's details in `dist/confidentialitate.html` (the highlighted `[ … ]` placeholders: company name, CUI, registered address, contact email).
- [ ] Sign up with a test email: the code arrives (check Spam), the consent screen appears, Contul meu shows 0 points and a QR.
- [ ] On a staff phone, scan the test QR, confirm a **Basic**, and check that the client sees **+100** (50 + 50 welcome).
- [ ] **Descarcă datele mele** downloads a JSON file; **Șterge contul** removes the account. Check in Supabase → Authentication → Users.
- [ ] Sign in with Google once.

## Free-plan limits worth knowing
| Service | Limit | Aristocut usage |
|---|---|---|
| Supabase Free | 500 MB database, 50,000 monthly active users, 2 free projects, pauses after 7 idle days | a few MB per year; the keep-alive prevents pausing |
| Brevo Free | 300 emails/day | one email per sign-in on a new device |
| Google OAuth | free, no billing | no review needed for email/profile scopes |
| GitHub Actions | free on public repos; 2,000 min/month on private ones | ≈1 minute per month |

> After step 1, also re-add the home-screen shortcut: in `dist/manifest.webmanifest` add `{ "name": "Contul meu", "url": "./cont.html" }` to `shortcuts`. The "Contul meu" button on the home page appears by itself once `dist/config.js` has real values.

---

## 8. Update: Clubul Aristocut (December 2026, ≈5 min)

Adds rebooking in one tap, the next-haircut reminder, the style card with optional photos, Club levels,
the rhythm/birthday/invite bonuses, the "Din salon" gallery and the "Primul tuns" certificate.
Everything stays on the free plans: no new service, no Storage bucket, no Edge Function.

**Order matters: run the SQL first, then publish the site.** The new pages call functions that don't exist
until the SQL has run.

1. Supabase → **SQL Editor** → **New query** → paste the whole of
   `supabase/migrations/20261206000001_club_style_reminders.sql` → **Run**. It should end with
   "Success. No rows returned". It only adds tables, columns and functions; existing accounts, visits and
   points stay as they are (old visits get their barber filled in from who confirmed them).
2. Merge the pull request (GitHub Pages publishes `dist/`).
3. Check on a phone: open Contul meu as a test client, tick **Frizerul poate adăuga poze**; on the staff phone
   scan the test code, pick **Tuns de**, confirm, write a note, add a photo, **Salvează fișa**; the client
   sees the style card and **Din nou: … cu …**.

### Changing the Club numbers
All bonus values live in one row, `public.club_settings` (Table Editor → club_settings), and the points are
computed from it. If you change a number, also update the two places where the rules are written out for
clients: the "Regulamentul pe scurt" list in `dist/cont.html` and "Regulamentul punctelor" in
`dist/confidentialitate.html`.

| Setting | Default | Meaning |
|---|---|---|
| `rhythm_days` / `rhythm_bonus` | 35 / 15 | +15 points when a paid visit comes within 35 days of the previous one |
| `regular_from` / `regular_bonus` | 3 / 10 | Obișnuit from 3 visits in 12 months, +10 per paid visit |
| `house_from` / `house_bonus` | 8 / 20 | Membru al casei from 8 visits in 12 months, +20 per paid visit |
| `birthday_bonus` | 50 | first paid visit in the birthday month, once a year, if the date was saved ≥ 30 days earlier |
| `invite_bonus` / `invite_yearly` | 50 / 10 | both get +50 at the friend's first visit; at most 10 invites a year per client |

### Storage budget
Style photos are stored in the database (compressed to ~30–60 KB each), not in Supabase Storage, because
account deletion and the 12-month clean-up run in SQL and Storage files can't be deleted from SQL. Only the
latest visit's photos are kept per client (plus any the client made public), so 2,000 clients with photos use
roughly 100–200 MB of the 500 MB free database.
