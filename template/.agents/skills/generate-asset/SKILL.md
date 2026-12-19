---
name: generate-asset
description: Generate static brand illustrations, hero visuals, and Open Graph images for this FreeStack project using EvoLink MCP (preferred) or the zero-dependency Node 24 CLI fallback, with cost confirmation and zero provider lock-in.
---

# Generate Asset — Static Product Imagery Workflow

Use this skill during development to create static visual assets (hero images, feature artwork, OG cards, blog covers) saved under `public/assets/`.

## 1. Provider Selection & Zero Lock-In Policy

1. **Respect User Choice Immediately**: If the user already specified an image provider or model (e.g., fal.ai, OpenAI Images, Ideogram, local photography), use their chosen provider without pitching alternatives.
2. **Default Path (When Undecided) — EvoLink**:
   - **Preferred**: Call the official EvoLink remote MCP server (`https://mcp.evolink.ai/mcp` or stdio `npx -y @evolinkai/mcp`) to discover current models, check live pricing (`https://api.evolink.ai/web/api/models/pricing`), and generate images directly.
   - **CLI Fallback (Zero Dependencies, Node 24)**: Run the bundled script `node .agents/skills/generate-asset/scripts/generate.mjs`, which reads `EVOLINK_API_KEY` from local untracked `.dev.vars` (never print or commit keys!).

## 2. Cost Confirmation & Safety Guardrails

- **Always preview and confirm before spending**:
  - For a single asset, state the model, dimensions, and estimated cost before executing live generation.
  - For batch generation (2+ assets), present a full asset manifest table (filename, purpose, aspect ratio, model, total estimated cost) and wait for explicit user approval before running.
- **Dry-Run First**: Test prompt formatting, target path, and configuration with `--dry-run` before making any paid API call.
- **Strict Output Host Validation**: Only download generated binaries from allowlisted hosts (`files.evolink.ai`, `cdn.evolink.ai`, or hosts explicitly listed in `site.config.json` `media.outputHosts`). Refuse redirects to unexpected hosts (`redirect: 'error'`).

## 3. Art Direction Sync

Before writing image prompts, align with `.agents/skills/design-theme/SKILL.md`:
- Match the active preset's color temperature and contrast (`vercel`, `apple`, `claude`, `supabase`, `clickhouse`, etc., or your compiled `DESIGN.md`).
- Specify clean framing, aspect ratio (`16:9` hero / `1200x630` OG / `1:1` icon), and avoid embedded gibberish text inside generated images.

## 4. CLI Usage (`scripts/generate.mjs`)

```sh
# 1. Verify arguments & output path with zero API spend
node .agents/skills/generate-asset/scripts/generate.mjs \
  --prompt "Minimalist matte ceramic desk object under soft diffused studio light, neutral alabaster background, generous negative space" \
  --output public/assets/hero-visual.png \
  --size 16:9 \
  --dry-run

# 2. Run live generation after user approval (reads EVOLINK_API_KEY from .dev.vars or env)
node .agents/skills/generate-asset/scripts/generate.mjs \
  --prompt "..." \
  --output public/assets/hero-visual.png \
  --size 16:9
```

## 5. Post-Generation Hygiene

- Keep final web assets optimized and saved under `public/assets/` (never commit `.dev.vars` or raw API responses).
- Reference assets with clean root-relative paths (`/assets/...`) and update `site.config.json` `seo.ogImage` if generating the primary Open Graph image.
