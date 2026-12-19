/**
 * Compatibility helper for call sites from earlier template versions.
 * All curated display and monospace fonts are now bundled locally as WOFF2 files
 * and declared via `@font-face` in `src/styles/fonts.css`, so the browser loads
 * the exact faces needed on the current page from same-origin static assets.
 */
export function ensurePresetFontLoaded(_preset?: string | null, _officialDemo = false): void {
  // Fonts are declared statically in fonts.css; no runtime network injection needed.
}
