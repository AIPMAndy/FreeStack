import { createContext, useContext } from 'react'
import type { AdminSessionData } from './api'

export interface AdminContextValue {
  readonly session: AdminSessionData
  readonly refreshSession: () => Promise<void>
}

export const AdminSessionContext = createContext<AdminContextValue | null>(null)

export function useAdminSession(): AdminContextValue {
  const ctx = useContext(AdminSessionContext)
  if (!ctx) {
    throw new Error('useAdminSession must be used within the /admin layout route.')
  }
  return ctx
}
