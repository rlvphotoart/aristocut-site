# RLV-25 / RLV-26: Recepție, ziua pe ore (spec for engineering)

Status: **design only, awaiting owner approval.** Nothing in `dist/` changed, nothing committed, pushed or deployed. Copy is Romanian. Tokens are the existing ones in `dist/styles.css` / `DESIGN.md`. All names and phones in the mockups are synthetic.

Files in `docs/design/rlv-25/`: `mockup-day-timeline.html` (open it, or append `#timeline`, `#sheet-add`, … to see one frame), 14 PNGs at 2x: `timeline`, `timeline-other`, `sheet-booking`, `sheet-add`, `sheet-block`, `sheet-move`, `toast`, `loading`, `empty`, `closed`, `offline`, `error`, `w320`, `w430`.

## 1. Problems fixed (from the owner's iPhone report)
Long single page → Agenda becomes its own full-screen view (the existing tab bar item "Agenda"; Scanare and Ca client unchanged). Date row overflow → two compact rows that fit 320 px. Add/Block forms overflow → bottom sheets, one column, no native `type=time` (steppers), controls 52 px high and `min-width:0`.

## 2. Screen: Ziua pe ore (`#agenda`, mockups 1–2)
Layout top to bottom: topbar (as today) · **day header** (sticky) · barber switch · **timeline scroller** (only this scrolls vertically) · floating "Adaugă" · tab bar.
- **Day header**: row 1 serif 30 px title "Marți, 15 dec." (single line, ellipsis, never wraps) + muted 13 px relative label (Azi / mâine / în 2 zile). Row 2: `‹` 44×44, `Azi` ≥64×44 (disabled on today), `›` 44×44, spacer, `Reîncarcă` 44×44 round icon button (`aria-label="Reîncarcă"`). Total ≤ 196 px, fits 320 px. Gutter 16 px.
- **Barber switch**: chips 44 px high, one pressed at a time ("Eu · <nume>" first, with a brass dot, then colleagues). Row scrolls horizontally *inside itself* if there are many (no page overflow). Default = the signed-in staff member's own barber. One barber per screen; no multi-column (columns of 3 barbers are < 100 px on a phone).
- **Timeline**: hour grid from salon open to close from `hours.js` (today Tue–Sat 11:00–20:00; read the constants, don't duplicate), 1 hour = **88 px** (30 min = 44 px, so even the shortest booking meets the 44 px tap target; 15 min snap = 22 px). Hour labels 13 px tabular, in a 62 px gutter; dashed half-hour line. Lane is `left:62px; right:16px`.
- On load for today: scroll so that "now − 1 h" is at the top; other days: scroll to opening hour. "Now" line (`#e9b07a`) with time label, today only.
- **Booking card** (`button`): radius 12, 1 px hairline-strong border, 4 px left bar coloured by status, name 15/650, second line (time range · service) only when card ≥ 52 px high, status label 11 px caps at right. Statuses: *programat* brass bar + start time; *a venit* sage; *nu a venit* clay; *anulat* is hidden (as a fact to confirm, D3); *timp blocat* hatched grey, label "Blocat". Overlapping bookings of the same barber (should not happen) stack at 50% width each.
- **Empty slot tap**: tapping the grid outside a card snaps to the nearest 15 min and opens the Add sheet with that time (ghost dashed brass slot shown for 150 ms behind the sheet). Slots in the past are allowed (walk-in already seated). Outside opening hours the grid is not drawn (hours only); closed days show the full open-hours grid with a banner (mockup 10).
- **Adaugă** floating pill (brass, 52 px high) bottom-right above the tab bar: opens the Add sheet with the next free quarter-hour. Only one brass element is on screen at a time besides the sheets' primary button.
- Bottom padding of the scroller = tab bar clearance (≈ 100 px + safe area) so the last hour is reachable.

## 3. Sheets (bottom sheets, mockups 3–6)
Shared: `<dialog class="sheet">` (existing sheet style: radius 22 22 0 0, grab handle, scrim `rgb(8 11 8/.62)`), padding `10 20 calc(16px + safe-area)`, max-height 88 vh with internal scroll, closes by swipe-down, scrim tap, Esc, or Renunță. Focus moves to the sheet heading on open and returns to the tapped card/slot on close. Every control ≥ 44 px; primary 56 px.

**Detalii programare** (tap a booking): eyebrow "Programare · 14:00–15:00", serif 30 px client name, chips (serviciu, ora, status), phone line + `Sună` (`tel:`, 44 px), then:
1. Primary brass **Confirmă vizita · scanează QR** (opens the Scanare view with this booking prefilled; this is the loyalty path, QR only).
2. Row of three 64 px buttons: **A venit** (confirms without QR), **Mută**, **Anulează** (clay text).
3. Quiet text button **Nu a venit**.
For `a venit` / `nu a venit` / `anulat` the primary becomes **Înapoi la programat**. Blocks open a smaller sheet with **Deblochează** only.
Reach: tap card (1) + tap action (2) = **max 2 taps** for every action. `Sună` is 2 taps (the call dialog is the OS).
**Anulează has no confirm dialog**: it executes, closes the sheet and shows a toast "Programarea lui X a fost anulată · Anulează acțiunea" for 6 s (mockup 7; undo = `staff_set_status(booked)`). Same pattern for Nu a venit and Deblochează. This keeps 2 taps and is reversible.

**Adaugă programare** (mockup 4): segmented control [Programare | Blochează timp] (44 px), then Ora (stepper `− 15:00 +`, 15 min, within open hours, 52 px) + Frizer (select), Serviciu (select, "name · minutes min"), Numele clientului (required), Telefon (optional, `inputmode=tel`), primary **Adaugă în agendă**. Fields stack in one column; the two short fields sit in a 2-col grid at ≥ 340 px and stack below it.
**Blochează timp** (mockup 5): De la / Până la steppers, Motiv as 4 chips (Pauză, Masă, Liber, Altceva; saved as the existing `note`), switch "Toată ziua" (hides the steppers), primary **Blochează timpul**.
**Mută** (mockup 6): Ziua stepper (‹ date ›), Ora stepper, Frizer select, primary **Mută programarea**.
Errors (slot taken, validation) show as a `notice` above the primary button inside the sheet; the sheet stays open and keeps the entered values. Submit button shows a busy state and is disabled while the request runs.

## 4. States (mockups 7–12)
| State | Behaviour |
|---|---|
| Loading | skeleton cards on the real hour grid, header live, Reîncarcă disabled, `aria-busy=true` on the scroller. Sheets never wait on it. |
| Empty day | grid visible, centred "Nicio programare · Atinge o oră liberă ca să adaugi una." (serif 30 / sans 15). |
| Closed day | banner "Salonul e închis în ziua aceasta. Programările de aici sunt adăugate manual." Grid stays usable. |
| Offline | banner "Ești offline · agenda de la 13:32" + Încearcă; last loaded agenda stays; Adaugă/Mută/Anulează disabled (45% opacity, `aria-disabled`). Reuses the existing offline page style from RLV-10. |
| Error | clay banner "Nu am putut încărca agenda. Încearcă din nou." + Reîncearcă; grid stays. |
| Undo toast | 6 s, 56 px high, over the tab bar region, `role=status`. |

## 5. Sizes, safe areas, responsive
- Tap targets ≥ 44 px (nav 44, chips 44, steppers 52, actions 52–64, FAB 52). Body text ≥ 15 px; only the 11 px caps status label and 13 px hour labels are smaller.
- No horizontal page scroll at 320–430 px (frames `w320`, `w430`, 390). `min-width:0` on grid children, titles ellipsise, only the chip row may scroll horizontally.
- Safe areas via `env(safe-area-inset-*)` for the sheet and tab bar (the mockups simulate 47/34 px). Header does not scroll away.
- From 760 px (desktop/tablet): same view centred, max-width 560 px (a wider multi-column desk view is out of scope here).
- Contrast: brass on `#222820` 8.4:1; sage/clay labels on `#1a221c` ≥ 4.5:1 (re-check clay `#d08a6e` when building). Motion: none required; the sheet may reuse the existing 260 ms slide. Respect `prefers-reduced-motion`.
- Accessibility: each card `aria-label="14:00–15:00, Răzvan T., Tuns + barbă, programat"`; chips are a radiogroup; sheets are real `dialog`s.

## 6. Scope, data and privacy
- Existing data/RPC only (`staff_set_status`, the add/block/move RPCs in `staff-agenda.js`); no new backend. Engineering needs one small read: the signed-in staff member's own barber id (exists as `barbers` + staff link? to confirm with Andrei).
- **Removed vs today: the free-text "Notă (opțional, doar pentru personal)" on bookings** (RLV-10 rule: no client notes). The block "Motiv" stays (not about a client). Client no-show warning badge is not shown in the timeline; it can stay in the detail sheet if the owner wants (D3).
- Loyalty stays QR only (primary action routes to Scanare). No photos, no Fresha UI. The hint about Fresha bookings stays in the "Despre" text, outside this view.
- The Luna în cifre block moves to its own "Luna" screen or stays below Scanare (out of scope; keep as is).

## 7. Decisions for the owner
- **D1 Approve** this design to go to engineering (Andrei/Elena) as a PR for review (no deploy without a second approval).
- **D2 "A venit" without QR** is kept as a secondary button (today's behaviour). Alternative: remove it so every visit is QR-confirmed (stronger loyalty, harder when a client has no phone). Default: keep.
- **D3 Show cancelled bookings?** Default: hidden from the timeline; also the no-show history badge only in the detail sheet.
- **D4 One barber per screen** with chips (default) vs a multi-lane "Toți" view. Default: chips.
- **D5 Free-text note on bookings removed** (see §6). Default: remove.

## 8. Owner decision (recorded 2026-12-13, task RLV-26, authenticated answer from the board user)
**D1 APPROVED**: design goes to engineering as a PR for review. No deploy/merge without a separate explicit approval.
Answers to D2–D5 (these override the defaults and the mockups where they differ):
- **D2 = remove "A venit" without QR.** Visits are confirmed only by QR. In the detail sheet (mockup 3) delete the "A venit" button: the row becomes **Mută** and **Anulează** (two 64 px buttons, 50/50); primary stays **Confirmă vizita · scanează QR**; quiet **Nu a venit** stays.
- **D3 = show cancelled bookings**, dimmed (45% opacity, strikethrough name, label "Anulat", clay bar). Tapping opens the sheet with **Înapoi la programat**. The no-show badge stays in the detail sheet.
- **D4 = chips**, one barber per screen (as mocked).
- **D5 = free-text booking note removed.** "Motiv" on blocks stays.
Mockup PNGs/HTML were not re-rendered for D2/D3; this section is authoritative.
