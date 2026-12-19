---
name: design-theme
description: Select, compile, and craft a bespoke, Apple-HIG quality visual identity for this FreeStack project using the 10 curated zero-purple pure-MIT DESIGN.md systems, the 82-entry pure-MIT DESIGN.md catalog, the zero-dependency OKLCH + Structural Personality compiler, and the Base UI primitives without leaving any generic template feel.
---

# Design Theme — DESIGN.md & Bespoke Product Identity Workflow

Use this skill whenever the user starts a new product visual pass, asks to customize brand colors, switch design systems, refresh typography, polish dark/light mode, or eliminate a generic starter appearance.

## 1. Read Before Styling

1. Read `site.config.json` (inspect `officialDemo` and `theme: { preset, designSlug, mode }`).
2. Read `scripts/design-catalog.json` (82 pure-MIT categorized design systems) and check whether a root `DESIGN.md` already exists.
3. Read `src/styles/tokens.css`, `src/styles/presets.css`, `src/styles/design-tokens.css`, and `src/styles/globals.css`.
4. Read `.agents/skills/design-theme/references/design-craft.md` for the 10 curated zero-purple pure-MIT presets, Design Read template, 3-dial tuning system, and anti-template checklist.

> **Dual-Track Rule**: Generated user products (`officialDemo: false`) are **never** locked to the official FreeStack warm rice-paper palette. Default to `vercel` or select/compile the `DESIGN.md` language that genuinely fits the user's product domain.
> **Original Brand Rule**: A `DESIGN.md` provides **only** visual design tokens, typography hierarchy, and structural layout discipline. Always replace **100%** of third-party brand names, logos, domains, and copy with the developer's own product identity.

## 2. Four-Step Craft Procedure

### Step 1 — Recommend 3 Category-Matched `DESIGN.md` Directions & Write a 5-Line Design Read
Before editing CSS, inspect the user's product domain (`ai`, `devtools`, `saas`, `fintech`, `consumer`, `editorial`, `creative`) via `pnpm run design:use -- --list --category <category>` and propose **3 visually distinct `DESIGN.md` options** (preferring the 10 offline-ready zero-purple pure-MIT curated systems first):
- **AI / Writing / Research**: `claude` (warm ivory parchment + terracotta + editorial serif), `resend` (OLED cinema black + oversized serif display), `vercel` (Swiss monochrome precision + Geist Mono).
- **SaaS / Fintech / Enterprise**: `wise` (Nordic sage canvas + lime pill CTA + heavy 800 display), `ibm` (0px Carbon architectural tiles + 300 Light display + cobalt blue), `posthog` (olive field-manual paper + tactile amber controls).
- **DevTools / APIs / Databases**: `supabase` (dark-first graphite terminal + emerald signal + monospace metrics), `clickhouse` (obsidian high-voltage console + electric gold), `vercel` (architectural hairline grid).
- **Consumer / Commerce / Marketplaces**: `apple` (spatial silver whitespace + 20px cards + optical action blue pills), `airbnb` (warm coral crimson + 18px ambient-shadow cards), `claude` (humanist warmth).

Then state a concise 5-line **Design Read**:
- **Product Audience & Mood**: who uses this app and what atmosphere it should project.
- **Chosen `DESIGN.md` Slug**: selected direction from the 10 curated zero-purple systems or 82-entry pure-MIT catalog.
- **3 Dials**: Chroma (`muted` / `balanced` / `vivid`), Geometry (`sharp 0px` / `crisp 6–8px` / `spatial 18–20px + pill`), Density (`compact` / `comfortable` / `airy`).
- **Typography Pairing**: display vs. body vs. tabular mono for metrics/credits.
- **Imagery Direction**: whether hero/OG visuals should be generated via `.agents/skills/generate-asset/SKILL.md` to share the exact palette and lighting.

### Step 2 — Write Root `DESIGN.md` & Compile Semantic OKLCH + Structural Personality Tokens
1. Apply the chosen design system with the zero-dependency CLI:
   ```sh
   pnpm run design:use -- <slug>
   ```
   This writes root `DESIGN.md`, compiles injection-safe OKLCH + Structural Personality dual-mode tokens into `src/styles/design-tokens.css` (scoped to `:root[data-preset="design-md"]`), and updates `site.config.json`. Pass `--offline` for instant offline selection among the 10 built-in zero-purple MIT curated systems (`vercel`, `apple`, `claude`, `airbnb`, `supabase`, `wise`, `ibm`, `clickhouse`, `posthog`, `resend`).
2. To tune your own brand primary color or radius, edit root `DESIGN.md` directly and recompile:
   ```sh
   pnpm run design:compile
   ```
3. **Keep semantic status tokens strictly decoupled from brand primary**:
   - Brand interactive color → `--primary` / `--primary-foreground` / `--ring`
   - Errors & destructive actions → `--destructive` (never tie error text to `--primary`)
   - Confirmations & alerts → `--success` and `--warning`
4. Preserve both `@media (prefers-color-scheme: dark)` and explicit `:root[data-theme="dark"]` / `:root[data-theme="light"]` overrides so SSR hydration stays zero-FOUC, and never load unnecessary external webfont families inside `src/routes/__root.tsx`.

### Step 3 — Read All 9 `DESIGN.md` Chapters & Craft Components with Primitives
- Read root `DESIGN.md` in full (Visual Theme, Color Palette, Typography Rules, Component Stylings, Layout Principles, Depth & Elevation, Do's & Don'ts, Responsive Behavior, Agent Prompt Guide) before writing or refactoring routes and blocks.
- Compose UI surfaces from `src/components/ui/*` (`Button`, `Card`, `Dialog`, `Sheet`, `Sidebar`, `Table`, `Tabs`, `Select`, `Input`, `Textarea`, `Badge`, `DropdownMenu`, `Tooltip`, `Skeleton`, `Toaster`) using semantic Tailwind v4 utilities (`bg-background`, `bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary`, `text-destructive`).
- Maintain `ring-1 ring-foreground/10` hairline framing, `44px` minimum mobile tap targets, `16px` mobile inputs (preventing iOS Safari zoom), `tabular-nums` on every price/credit/counter, and `word-break: keep-all` for Korean.
- Never copy third-party brand marks, names, or placeholder text from `DESIGN.md`; author original copy and assets for the user's brand.

### Step 4 — Verify Visually & Run Quality Gates
1. Check desktop (`1440×900`) and mobile (`390×844`) in both light and dark modes with zero horizontal overflow (`scrollWidth === innerWidth`) and readable contrast (`>= 4.5:1`).
2. Run project verification:
   ```sh
   pnpm run lint && pnpm run typecheck && pnpm run build
   ```
3. Coordinate with `.agents/skills/generate-asset/SKILL.md` if bespoke hero/OG artwork is needed, and run `.agents/skills/launch-audit/SKILL.md` before launch.
