import { createFileRoute } from '@tanstack/react-router'
import { useAccountWorkspace } from '../commerce/account-context.tsx'
import { AccountSlot, hasKeys } from '../commerce/account-slot.tsx'
import { getAuthCopy } from '../commerce/auth/auth-copy.ts'
import { messages } from '../commerce/messages.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { Card, CardContent } from '../components/ui/card'

export const Route = createFileRoute('/account/apikeys')({ component: AccountApiKeysPage })

function AccountApiKeysPage() {
  const { language, dashboard, scope, readOnlyViewAs, refresh } = useAccountWorkspace()
  const copy = messages[language]
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)
  const { space } = dashboard

  if (!hasKeys || !space.agent) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          {copy.unavailable}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground">
          {ui.navApiKeys}
        </h1>
      </div>

      <AccountSlot
        section="keys"
        scope={scope}
        session={space.session}
        language={language}
        role={space.role}
        kind={space.kind}
        readOnlyViewAs={readOnlyViewAs}
        readOnlyTooltip={words.viewAsReadOnlyTooltip}
        onScopeChanged={() => void refresh(copy.changed)}
      />
    </div>
  )
}
