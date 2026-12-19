# Design Craft Reference — DESIGN.md Systems, Apple HIG & Anti-Template Playbook

This reference guides visual direction, `DESIGN.md` token compilation, OKLCH color engineering, typography hierarchy, surface craft, and quality verification for products built with **FreeStack** (Cloudflare Workers + TanStack Start + Tailwind CSS v4 + `@base-ui/react`).

---

## 1. The Design Read (Always Decide Before Coding)

Never start changing colors blindly. Spend 30 seconds writing a structured **Design Read** tailored to the product domain:

```text
Domain:          Developer workflow SaaS / AI workspace / Fintech ledger / Consumer tool
DESIGN.md Pick:  vercel | apple | claude | airbnb | supabase | wise | ibm | clickhouse | posthog | resend (or 82-MIT-catalog slug)
Primary Surface: Pure light canvas with dark-mode parity | Warm parchment / sage / olive paper | Dark-first terminal/cinema stage
Accent Intent:   Monochrome ink authority | Action blue | Terracotta warmth | Coral crimson | Emerald signal | Nordic lime | Electric gold | Tactile amber
3 Dials:         Chroma [low|mid|high] · Geometry [0px sharp|6-10px crisp|18-20px+pill spatial] · Density [compact|balanced|airy]
Type Voice:      Clean grotesque sans | Editorial serif display | Light 300 architectural | Heavy 800 display | Technical mono labels
```

---

## 2. Ten Built-In Curated Zero-Purple Pure-MIT `DESIGN.md` Presets (`src/styles/presets.css`)

Every generated project includes **10 production-compiled, zero-purple, pure-MIT `DESIGN.md` presets** (ready offline for instant Admin live-preview and CLI switching) plus an **82-entry pure-MIT catalog** (`scripts/design-catalog.json`) via `pnpm run design:use -- <slug>`:

| Preset / Slug | Visual Character | Default Mode | Geometry (`Card` / `Btn`) | Typography Voice | Ideal Product Categories |
| --- | --- | --- | --- | --- | --- |
| `vercel` | Swiss monochrome precision, stark ink CTA, architectural hairline grids (**default**) | `system` | `8px` / `6px` | Geist (`600`, `-0.04em`) + Geist Mono | General SaaS, developer platforms, cloud & AI builders |
| `apple` | Spatial silver canvas (`#f5f5f7`), crisp floating white cards, optical Action Blue pills | `system` | `20px` / `9999px` | SF Pro Display & Text (`600`) | Consumer apps, hardware, visual showcases, studios |
| `claude` | Warm ivory parchment (`#faf9f5`), terracotta primary CTA, humanist editorial poise | `system` | `14px` / `10px` | Newsreader serif (`500`) + Inter | AI assistants, writing tools, knowledge & research products |
| `airbnb` | Warm white canvas, coral crimson CTA, friendly heavy display, soft ambient shadows | `system` | `18px` / `10px` | Plus Jakarta Sans (`700`) | Marketplaces, consumer communities, commerce & lifestyle |
| `supabase` | Graphite dark-first terminal (`#121212`), top 1px inner sheen, high-clarity emerald CTA | `dark` | `8px` / `6px` | Inter (`600`) + JetBrains Mono | Backend APIs, databases, open-source developer infra |
| `wise` | Nordic sage canvas (`#f2f5f0`), pure white island cards, lime pill CTA with forest ink | `system` | `20px` / `9999px` | Plus Jakarta Sans (`800`, `-0.038em`) | Fintech, cross-border billing, modern consumer finance |
| `ibm` | Razor-sharp `0px` architectural tiles (`#f4f4f4`), pure cobalt blue, zero shadow | `system` | `0px` / `0px` | IBM Plex Sans (`300 Light`) + Plex Mono | B2B enterprise software, regulated data platforms |
| `clickhouse` | Obsidian dark-first performance stage (`#0a0a0a`), electric gold CTA & mono metrics | `dark` | `10px` / `6px` | Inter (`700`, `-0.035em`) + JetBrains Mono | Real-time analytics, AI inference infra, performance tools |
| `posthog` | Olive-cream field-manual paper (`#eeefe9`), crisp borders, tactile offset-shadow amber buttons | `system` | `6px` / `6px` | IBM Plex Sans (`700`) + Plex Mono | Product analytics, developer tools, indie hacker SaaS |
| `resend` | Pure OLED black cinema stage (`#000000`), translucent hairlines, luminous white pill CTA | `dark` | `12px` / `9999px` | Newsreader serif (`400`) + Inter + Geist Mono | Email/API platforms, AI creative studios, flagship launches |

> **Special Presets**:
> - `design-md`: Automatically activated by `pnpm run design:use -- <slug>` or `pnpm run design:compile`, loading your project's compiled `src/styles/design-tokens.css`.
> - `editorial-paper`: Warm rice paper (`#FAF8F3`) & crimson seal (`#8F2429`) reserved automatically for `officialDemo: true` (and available as an optional classic choice).
> - Historical preset names (`neutral-craft`, `cobalt-saas`, `midnight-studio`, `mono-terminal`, `forest-organic`, `linear.app`, `stripe`, `notion`) remain transparently mapped via `LEGACY_PRESET_ALIASES` in `src/theme.ts`.

---

## 3. Zero-Dependency `DESIGN.md` Compiler Pipeline

Running `pnpm run design:use -- <slug>` (or editing root `DESIGN.md` and running `pnpm run design:compile`):

1. **Parses Both Formats**: Supports both YAML frontmatter (`colors`, `typography`, `rounded`, `spacing`, `components`) and 9-chapter Markdown `DESIGN.md` documents.
2. **Synthesizes Dual-Mode OKLCH Tokens**: Automatically derives missing dark or light counterpart surfaces in perceptual OKLCH space while keeping `light` and `dark` backgrounds cleanly separated.
3. **Enforces WCAG AA Contrast**: Verifies body text (`>= 7.0:1`), muted copy (`>= 4.5:1`), and primary button foreground/background (`>= 4.5:1`) across both light and dark modes.
4. **Injection-Safe Output**: Re-serializes every color strictly from numeric OKLCH channels, allowlist-sanitizes font stacks (zero unsolicited external webfont requests), clamps corner radii (`0px`–`24px`), and emits shadows strictly from safe templates.
5. **Keeps Status Colors Decoupled**: `--destructive`, `--success`, and `--warning` stay constant and independent of brand `--primary`, while all `--a7s-*` legacy aliases remain bound to semantic variables automatically.

---

## 4. The Three Design Dials

Adjusting these three orthogonal dials prevents every app from converging on the same look:

### Dial 1 — Chroma (Color Restraint)
- **90 / 8 / 2 Budget**: 90% neutral canvas & surface tokens (`--background`, `--card`, `--sidebar`), 8% structural foreground & muted copy (`--foreground`, `--muted-foreground`), 2% intentional accent (`--primary`, `--ring`).
- **Low Chroma (0.002–0.015 in OKLCH)**: feels architectural, calm, and durable.
- **Targeted Accent Chroma (0.12–0.21 in OKLCH)**: reserve higher chroma strictly for primary CTAs, active tabs, and focus rings — never wash entire card grids in saturated gradients.
- **Decoupled Status Colors**: Keep `--destructive` (crimson/red), `--success` (emerald), and `--warning` (amber) constant across brand theme switches.

### Dial 2 — Geometry (Corner & Border Rhythm)
- **Concentric Radius Law**: Inner elements nested inside a card with padding `P` should follow `innerRadius = max(2px, outerRadius - P / 2)`.
- **Hairline Framing**: Prefer `ring-1 ring-foreground/10` (translucent luminance-adaptive hairlines) over heavy opaque `2px` gray borders. In dark mode, add a faint top specular edge (`inset 0 1px 0 oklch(1 0 0 / 0.06)`) on elevated cards and modals so surfaces separate cleanly without muddy drop shadows.

### Dial 3 — Density & Whitespace
- **Tool / Admin Surfaces**: Compact vertical rhythm (`h-9` controls, `12px–16px` card padding, `tabular-nums` aligned columns, max 1 primary CTA per toolbar).
- **Marketing / Landing Surfaces**: Generous breathing room (`py-16` to `py-24` section cadence, max 65–72ch line measure, single clear focal element per viewport).

---

## 5. Typography & Multilingual (8-Locale) Discipline

FreeStack ships with 8 built-in locales (`en`, `zh`, `ja`, `ko`, `de`, `fr`, `es`, `pt`):

- **Hierarchy Over Decoration**: Use weight (`500` / `600`), tight display tracking (`tracking-tight` / `-0.025em`), and luminance contrast rather than excessive font sizes or colored glow text.
- **Line Wrapping**: Apply `text-wrap: balance` on headings (`h1`–`h3`) and `text-wrap: pretty` on body paragraphs.
- **Numeric Precision**: Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) to credit balances, currency amounts, dates, table columns, and analytics KPIs.
- **CJK & European Expansion**:
  - Reserve ~30% horizontal slack in buttons, nav pills, and badges for German (`de`), French (`fr`), and Spanish (`es`) string expansion.
  - Keep `word-break: keep-all` on Korean (`:lang(ko)`) so syllables never fracture mid-word.
  - Avoid uppercase tracking (`uppercase tracking-widest`) on CJK strings; reserve it strictly for short Latin micro-labels.

---

## 6. Anti-Template & Brand Originality Checklist

Reject these mistakes before shipping:

1. **Zero Borrowed Brand Identity**: Never retain any third-party brand name, logo, trademark, or proprietary font binary referenced inside a `DESIGN.md`; ship 100% original product branding.
2. **No Unsolicited Neon Gradients**: Do not default to violet-to-cyan hero blobs or glowing neon card borders unless the brand explicitly demands it.
3. **No Default Warm-Beige Everywhere**: Only use warm ivory/paper tones when the product genuinely calls for an editorial/humanist voice (or when `officialDemo: true`).
4. **No Gradient Text on Every Heading**: Plain high-contrast ink (`text-foreground`) reads sharper and ages better than rainbow `bg-clip-text`.
5. **No Fake Glassmorphism Over Busy Patterns**: Use subtle translucent backdrop blur (`bg-popover/96 backdrop-blur-xl`) strictly on sticky headers, sheets, dialogs, and floating menus.
6. **No Decorative Fake KPI Sparklines or Stock Badges**: Every badge, metric, or chart must represent real state or real data.
7. **No Overstuffed Navigation Bars**: Keep top navigation clean (4–6 items max) and collapse cleanly into `Sheet` drawers on mobile (`< 768px`).

---

## 7. Art Direction Alignment with `generate-asset`

When generating hero illustrations, product thumbnails, or OG images via `.agents/skills/generate-asset/SKILL.md`:

- **Match Lighting to Active `DESIGN.md` Mode**: Specify studio key lighting and surface tones that harmonize with the active design system (e.g., matte alabaster studio lighting for `apple` / `vercel` light; rim-lit obsidian surfaces for `supabase` / `clickhouse` / `resend`).
- **Maintain Negative Space**: Request generous calm margins on one side when text overlays or headlines sit nearby.
- **One Visual Language**: Keep a single cohesive medium across the entire site.

---

## 8. Pre-Flight Visual Verification Matrix

| Check | Desktop (`1440×900`) | Mobile (`390×844`) |
| --- | --- | --- |
| **Light Mode** | Distinct canvas/card separation, readable muted copy (`>= 4.5:1`), clear primary CTA | `scrollWidth === 390`, touch targets `>= 44px`, inputs `>= 16px` |
| **Dark Mode** | Zero white flashes on SSR hydration, crisp hairline card edges, legible dialogs/toasts | `scrollWidth === 390`, drawer/sheet opens cleanly without body scroll bleed |
| **Focus & Keyboard** | Visible `:focus-visible` ring on every interactive control, Escape closes dialogs/sheets | Logical tab order, no trapped focus |
| **States** | Empty, loading (`Skeleton`), validation error (`text-destructive`), and disabled states all legible | Sticky toolbars and bottom actions do not overlap form inputs |
