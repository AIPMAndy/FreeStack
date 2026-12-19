export function secureOrigin(value?: string): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
      url.pathname === '/' && url.hostname.includes('.') ? url.origin : null
  } catch {
    return null
  }
}
