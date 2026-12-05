---
version: alpha
name: aristocut-atelier
description: "Atelier — a barbershop after hours. Olive-black canvas (#151c17), warm cream ink (#f7efdf) and one brass action colour (#dfbd80). Headlines in light, tightly set Instrument Serif with a single italic brass phrase; everything functional in the system sans. Photography carries the mood, hairlines carry the structure, and the brass '67' house plate is the one ornament. Shared 1:1 with the iPhone app's DesignSystem.swift."

colors:
  deep: "#101610"
  canvas: "#151c17"
  sheet: "#1a221c"
  surface: "#1d261f"
  olive: "#263128"
  hairline: "rgba(210,198,177,0.16)"
  hairline-strong: "rgba(210,198,177,0.28)"
  ink: "#f7efdf"
  ink-muted: "#d2c6b1"
  ink-subtle: "#8e9585"
  primary: "#dfbd80"
  primary-hover: "#e9cd96"
  on-primary: "#222820"
  plate: "#dfbd80"
  on-plate: "#272315"
  focus-ring: "#dfbd80"
  success: "#9fd4a6"
  closed: "#d08a6e"

typography:
  display-xl:
    fontFamily: Instrument Serif
    fontSize: 112px
    fontWeight: 400
    lineHeight: 0.95
    letterSpacing: -2px
  display-lg:
    fontFamily: Instrument Serif
    fontSize: 72px
    fontWeight: 400
    lineHeight: 1.0
    letterSpacing: -1.2px
  headline:
    fontFamily: Instrument Serif
    fontSize: 48px
    fontWeight: 400
    lineHeight: 1.05
    letterSpacing: -0.6px
  title-serif:
    fontFamily: Instrument Serif
    fontSize: 30px
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: -0.3px
  title:
    fontFamily: system-ui
    fontSize: 17px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: 0
  body:
    fontFamily: system-ui
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0
  body-sm:
    fontFamily: system-ui
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: 0
  eyebrow:
    fontFamily: system-ui
    fontSize: 11px
    fontWeight: 650
    lineHeight: 1.0
    letterSpacing: 2.2px

rounded:
  plate: 3px
  control: 14px
  card: 18px
  pill: 999px

spacing:
  "1": 4px
  "2": 8px
  "3": 12px
  "4": 16px
  "5": 20px
  "6": 24px
  "8": 32px
  "12": 48px
  "16": 64px
  "24": 96px
  "30": 120px
---

# Aristocut — Atelier Design System

## Brief
Website and free home-screen web app for Aristocut Barbershop, Strada Nițu Vasile 67,
București Sector 4. Audience: men 20–50, mostly on a phone, often returning clients.
Primary action: **Programează-te** (book in Fresha). Secondary: pick my barber, get
directions, check today's hours. Feel: **crafted, calm, confident**, not hipster-kitsch
and not corporate. Romanian first, so every font must render ă â î ș ț. Dark only. WCAG 2.2 AA.
Must stay visually identical to the iPhone app (Direction A, "Atelier").

## References
- **Main reference: `suno`.** The "room with the lights down" structure: near-black warm canvas,
  ivory rather than white text, a light serif set large and tight for feeling, the sans
  for everything functional, one filled primary action per view, hairlines instead
  of shadows, and imagery bringing the colour. Suno's own substitute for its serif is
  Instrument Serif, the face Aristocut already uses.
- **Desktop pacing: `bugatti`.** On wide screens: full-bleed photography, a
  single sentence and a single action in the hero, and 120px of silence between bands.
- **Colour discipline: `oura`.** The earth-tone family (olive, sage, brass) works as
  surfaces and accents, with exactly one colour reserved for the decisive action.
- **Our own:** olive-black instead of neutral black, brass instead of ivory for the
  action, the brass "67" house plate as the signature, Romanian-first copy.

## Overview
The first screen should feel like stepping into the shop at closing time: dim
olive-black walls, a warm photograph, one sentence in a light serif ("Un salon
*făcut de noi.*"), and one brass button that says what to do. Nothing is loud; quality
shows in spacing, type and restraint. On the phone it behaves like a native app
(sticky top bar, bottom tab bar, big tappable cards). On desktop it becomes an
editorial page: full-bleed photography and very large type, never a phone layout
stretched wide.

## Colors
- `canvas` #151c17 is every page background; `deep` #101610 is used only for the footer
  and photo scrims. `sheet` and `surface` are the two card levels; `olive` is for
  selected or "today" rows and secondary buttons.
- `ink` #f7efdf for headings and primary text (15.2:1 on canvas). `ink-muted` #d2c6b1
  for body copy (10.3:1). `ink-subtle` #8e9585 only for captions and footnotes
  (5.6:1 on canvas, 5.0:1 on surface). Never go darker than this for text.
- **Brass `primary` #dfbd80 has two jobs and no others:**
  1. the fill of the one primary action per view (text `on-primary`, 8.4:1);
  2. the one italic phrase in a display headline, plus eyebrows.
  Not for links, icons, borders, prices or decoration. "Program ›"-style links use
  `ink` with an underline on hover.
- `success` sage for the "Deschis" dot, `closed` clay for the "Închis" dot. Status only.
- Brass gradient (`#f5e0b5 → #dfbd80 → #b38750`) is reserved for the "67" plate.

## Typography
- **Instrument Serif** (OFL, self-hosted in `assets/fonts`, Latin Extended with
  Romanian diacritics) for display and section titles only, weight 400, never bold and
  never below 24px. Use italic for one phrase per headline, in brass.
- **System sans** (SF Pro on Apple, Roboto/Segoe elsewhere) for all UI and copy.
  Buttons and titles 600, copy 400.
- Scale: display-xl 112px (desktop hero only), display-lg 72px (desktop section openers,
  mobile hero at 56px), headline 48px (section titles; 40px on mobile), title-serif 30px
  (service and barber names), then 17/16/14px sans. Sizes jump from display straight down to
  text, with nothing in between.
- Prices and times use `font-variant-numeric: tabular-nums`. Use non-breaking spaces in
  "50 lei", "11:00 – 20:00" and "nr. 67".

## Layout
- Content container 1280px (desktop) with 20px gutters on mobile, 32px from 768px, 48px from 1200px; hero content and every section share the same left edge.
  The desktop hero breaks out to full-bleed.
- Section rhythm: 120px between bands on desktop, 64px on mobile. Inside cards, 16–24px.
- Grid: 12 columns on desktop, 4 on mobile. Services list max 720px. The team is three-up on
  desktop and a horizontal scroller on mobile. Style ideas are three-up portrait cards (4:5).
- Order of sections: Hero + actions → Servicii → Echipa → Idei → Locație + Program →
  Aplicația → Footer.

## Elevation & Depth
No drop shadows on cards. Depth comes from the surface ladder (canvas → sheet → surface
→ olive) and 1px `hairline` borders. The only shadows allowed are the soft one under
the "67" plate and the blur behind the sticky top bar and tab bar (backdrop blur 14px; over the full-bleed hero use a 18% top scrim instead,
canvas at 86%).

## Shapes
`card` 18px for cards and photos. `control` 14px for buttons and list rows. `pill` for
the mobile tab bar and status chips. `plate` 3px for the "67" plate only. Don't introduce
other radii.

## Components
- **Primary button** (brass): height 56px on mobile, 52px on desktop, radius 14px, title 17/600 +
  optional 14px subline, trailing ↗ when it leaves the site (Fresha). One per view.
  Hover: `primary-hover`. Focus: 3px brass ring with 3px offset. Pressed: scale .98.
- **Secondary button**: `olive` fill or 1px `hairline-strong` outline, ink text.
- **Status chip**: pill, `surface` fill, coloured dot + "Închis · deschidem mâine la 11:00".
- **Service row**: serif name 30px, sans description muted, price right-aligned
  tabular with duration below, chevron. Full row is the tap target (≥ 64px).
- **Barber card**: 4:5 portrait photo (same light, olive backdrop, eye level). While
  photos are missing, show the serif initial on `olive` and do **not** print
  "Fotografiile vin în curând"; just leave the card clean. Heart toggles "frizerul meu"
  (aria-pressed). The CTA is "Programează cu {Nume} ↗".
- **Hours table**: hairline rows, today highlighted with an `olive` row and a brass label.
- **"67" plate**: brass gradient, serif numeral, 3px radius, double rule. Top bar,
  location card and app-install block only.
- **Tab bar (mobile)**: floating pill, 5 items, the active item has a brass fill only for
  "Programare". Other active items use an `olive` fill.
- **Text field**: 52px, radius 14px, `deep` fill, 1px `ink-subtle` border (5.9:1, meets the 3:1
  UI rule; `hairline-strong` is too faint for an input edge), label 14/600 `ink` above, hint
  13px `ink-muted` below. Focus: the brass ring. Error: `closed` border plus a notice.
  The one-time code field is 28/600 sans, tabular, letter-spaced.
- **Notice**: `olive` fill, `ink` text, 8px status dot (`closed` error, `success` ok,
  `ink-subtle` neutral). Text is never coloured.
- **Account pages** (`cont.html`, `staff.html`, `confidentialitate.html`): same top bar, plus a
  "Contul meu" link (person icon, label from 768px). Page opener: eyebrow + serif headline
  (112/72/56px) with one brass italic phrase, then `surface` panels on the 12-column grid
  (7 + 5 on desktop, stacked on mobile). Sign-in: on mobile the form comes before the rules list.
- **Points balance**: serif numeral 112px desktop / 72px mobile, tabular. Progress bar 8px
  pill, `olive` track with an `ink` fill (not brass: brass stays for the action), marks at
  500 and 700.
- **Visit QR**: `canvas` modules on an `ink` field with a 4-module quiet zone, radius 14px,
  max 280px, with the 6-character code underneath in 28/600 tabular sans.
- **Choice card** (staff): 64px row, 1px `ink-subtle` border, serif 24px name, muted meta
  right; selected = `olive` fill + `ink` border.

## Do's and Don'ts
- Do use one brass action per view and one italic brass phrase per headline.
- Do use real photography of the shop and the barbers as soon as it exists, with the same
  light, the same olive backdrop and the same crop on every barber.
- Do write in Romanian, in the shop's own voice: short, warm, direct ("Programează-te",
  not "Rezervă acum serviciul dorit").
- Don't use honesty labels like "Imagine de atmosferă" or "Imagini ilustrative" on the
  hero. If an image is illustrative, replace it with a real one rather than labelling it.
- Don't lay out desktop as a scaled phone (half-width hero card, stacked buttons beside it).
- Don't add a second accent colour, gradients on text, or shadows on cards.
- Don't put the serif in buttons or below 24px.

## Responsive Behavior
| Width | Layout |
|---|---|
| < 768px | Native-app mode: sticky top bar, 16:10 hero card with headline over the photo, stacked action cards, bottom tab bar, team as scroller |
| 768–1199px | Hero photo full width in the container, headline 72px, actions in a 3-up row below |
| ≥ 1200px | **Editorial mode**: full-bleed hero photo (min 640px tall) with 112px headline bottom-left over a deep scrim, primary + secondary actions next to the headline, status chip top-right; no tab bar |
Touch targets ≥ 44px. Respect `prefers-reduced-motion`. `env(safe-area-inset-*)` on bars.

## Iteration Guide
- New section: serif `headline` title, one muted sentence (≤ 20 words) under it,
  content, 120/64px gap before the next band.
- New page in the web app: reuse the top bar and tab bar; one brass action at most.
- Before shipping: run `contrast_audit.py ./DESIGN.md --fail-only`, screenshot at
  1440 and 390, score with the design-expert critique, and check every Romanian
  diacritic in the serif.
- Keep tokens identical to `DesignSystem.swift` in `aristocut-ios`; change both or neither.
