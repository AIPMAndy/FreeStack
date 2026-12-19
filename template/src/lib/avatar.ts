/**
 * Deterministic 6-color editorial avatar palette (optical blue, emerald, warm terracotta,
 * coral crimson, ocean teal, refined slate) tuned for crisp light & dark readability.
 */
export const AVATAR_TONES: readonly string[] = [
  'bg-sky-500/14 text-sky-700 ring-sky-500/25 dark:bg-sky-400/16 dark:text-sky-300 dark:ring-sky-400/30',
  'bg-emerald-500/14 text-emerald-700 ring-emerald-500/25 dark:bg-emerald-400/16 dark:text-emerald-300 dark:ring-emerald-400/30',
  'bg-amber-500/16 text-amber-800 ring-amber-500/28 dark:bg-amber-400/16 dark:text-amber-300 dark:ring-amber-400/30',
  'bg-rose-500/14 text-rose-700 ring-rose-500/25 dark:bg-rose-400/16 dark:text-rose-300 dark:ring-rose-400/30',
  'bg-teal-500/14 text-teal-700 ring-teal-500/25 dark:bg-teal-400/16 dark:text-teal-300 dark:ring-teal-400/30',
  'bg-zinc-500/14 text-zinc-700 ring-zinc-500/22 dark:bg-zinc-400/16 dark:text-zinc-300 dark:ring-zinc-400/28',
]

export function avatarToneClass(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0
  }
  return AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length] ?? AVATAR_TONES[0]!
}

export function avatarInitials(displayName?: string | null, fallbackId?: string): string {
  const clean = displayName?.trim()
  if (clean) {
    const parts = clean.split(/\s+/).filter(Boolean)
    if (parts.length >= 2) {
      return `${Array.from(parts[0]!)[0] ?? ''}${Array.from(parts[1]!)[0] ?? ''}`.toUpperCase()
    }
    return Array.from(clean).slice(0, 2).join('').toUpperCase()
  }
  return Array.from(fallbackId ?? '??').slice(0, 2).join('').toUpperCase()
}
