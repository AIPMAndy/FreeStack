export interface CleanupReport {
  manifest: string
  cleaned: Array<Record<string, unknown>>
  warnings: string[]
  pendingManual: Array<Record<string, unknown>>
}

export function cleanupManifestFile(manifestPath: string, env?: NodeJS.ProcessEnv): Promise<CleanupReport>
export function cleanupStaleTempDirs(maxAgeMs?: number): string[]
