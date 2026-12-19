import type { ChildProcess } from 'node:child_process'

export function removeOwnedPersistDir(targetDir: string, expectedRunId?: string | null): boolean
export function terminateTree(
  child: ChildProcess | null | undefined,
  options?: { port?: number | null; gracefulMs?: number },
): Promise<void>
