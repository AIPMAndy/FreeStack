import { createFileRoute } from '@tanstack/react-router'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Lock,
  Plus,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { randomIdempotencyKey, useAccountWorkspace } from '../commerce/account-context.tsx'
import { getAuthCopy } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { messages } from '../commerce/messages.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { useConfirm } from '../components/patterns/ConfirmDialog'

export const Route = createFileRoute('/account/team')({ component: AccountTeamPage })

const TEAM_EXTRA: Record<string, {
  leaveTitle: string; leaveDesc: string; removeTitle: string; removeDesc: string
  transferTitle: string; transferDesc: string; dissolveTitle: string; dissolveDesc: string
  confirm: string; inviteAccepted: string; inviteReady: string; setNickname: string; setNicknameHint: string; save: string
}> = {
  en: { leaveTitle: 'Leave this team?', leaveDesc: 'You will lose access to this shared workspace until the owner invites you again.', removeTitle: 'Remove this member?', removeDesc: 'This member will immediately lose access to the team workspace.', transferTitle: 'Transfer team ownership?', transferDesc: 'The selected member becomes the owner of this team. You will no longer be able to manage billing or members as owner.', dissolveTitle: 'Dissolve this team?', dissolveDesc: 'This permanently dissolves the empty team workspace. Historical billing records are kept.', confirm: 'Confirm', inviteAccepted: 'Invitation accepted. Welcome to the team workspace.', inviteReady: 'Invitation sent.', setNickname: 'Add a display name so teammates recognize you.', setNicknameHint: 'Your nickname is only shown to members of your workspaces.', save: 'Save name' },
  zh: { leaveTitle: '确定退出该团队吗？', leaveDesc: '退出后你将无法访问该团队空间，需团队所有者重新邀请才能加入。', removeTitle: '确定移除该成员吗？', removeDesc: '该成员将立即失去当前团队空间的访问权限。', transferTitle: '确定转让团队所有权吗？', transferDesc: '所选成员将成为团队新所有者，你将不再以所有者身份管理账单与成员。', dissolveTitle: '确定解散该团队吗？', dissolveDesc: '解散后将关闭当前空团队空间，历史账务记录仍会依法保留。', confirm: '确认执行', inviteAccepted: '已接受邀请，欢迎加入团队空间！', inviteReady: '邀请已生成，请复制邀请码发送给对方。', setNickname: '设置一个昵称，方便团队成员认识你', setNicknameHint: '昵称仅在你的工作空间成员之间展示。', save: '保存昵称' },
  ja: { leaveTitle: 'このチームから退出しますか？', leaveDesc: 'オーナーが再度招待するまで、このワークスペースにアクセスできなくなります。', removeTitle: 'このメンバーを削除しますか？', removeDesc: 'このメンバーはすぐにチームへのアクセスを失います。', transferTitle: 'オーナー権限を譲渡しますか？', transferDesc: '選択したメンバーが新しいオーナーになります。', dissolveTitle: 'チームを解散しますか？', dissolveDesc: '空のチームワークスペースを解散します。履歴は保持されます。', confirm: '確認', inviteAccepted: '招待を承認しました。チームへようこそ！', inviteReady: '招待を作成しました。コードを共有してください。', setNickname: 'チームメンバーが認識できる表示名を設定しましょう', setNicknameHint: '表示名はワークスペースのメンバーにのみ表示されます。', save: '名前を保存' },
  ko: { leaveTitle: '팀에서 나가시겠습니까?', leaveDesc: '소유자가 다시 초대하기 전까지 이 워크스페이스에 접근할 수 없습니다.', removeTitle: '이 구성원을 제거하시겠습니까?', removeDesc: '구성원이 즉시 팀 워크스페이스 접근 권한을 잃게 됩니다.', transferTitle: '팀 소유권을 이전하시겠습니까?', transferDesc: '선택한 구성원이 새 소유자가 됩니다.', dissolveTitle: '팀을 해산하시겠습니까?', dissolveDesc: '빈 팀 워크스페이스가 해산됩니다. 기록은 보존합니다.', confirm: '확인', inviteAccepted: '초대를 수락했습니다. 팀에 오신 것을 환영합니다!', inviteReady: '초대가 생성되었습니다. 코드를 공유해 주세요.', setNickname: '팀 구성원이 알아볼 수 있도록 표시 이름을 설정하세요', setNicknameHint: '표시 이름은 워크스페이스 구성원에게만 보입니다.', save: '이름 저장' },
  de: { leaveTitle: 'Team wirklich verlassen?', leaveDesc: 'Du verlierst den Zugriff auf diesen Arbeitsbereich, bis der Besitzer dich erneut einlädt.', removeTitle: 'Mitglied entfernen?', removeDesc: 'Dieses Mitglied verliert sofort den Zugriff auf das Team.', transferTitle: 'Team-Besitz übertragen?', transferDesc: 'Das gewählte Mitglied wird neuer Besitzer dieses Teams.', dissolveTitle: 'Team auflösen?', dissolveDesc: 'Der leere Team-Arbeitsbereich wird aufgelöst. Abrechnungsdaten bleiben erhalten.', confirm: 'Bestätigen', inviteAccepted: 'Einladung angenommen. Willkommen im Team!', inviteReady: 'Einladung erstellt. Bitte teile den Code.', setNickname: 'Lege einen Anzeigenamen fest, damit dich das Team erkennt.', setNicknameHint: 'Dein Name ist nur für Mitglieder deiner Arbeitsbereiche sichtbar.', save: 'Namen speichern' },
  fr: { leaveTitle: 'Quitter cette équipe ?', leaveDesc: 'Vous perdrez l’accès à cet espace jusqu’à une nouvelle invitation du propriétaire.', removeTitle: 'Retirer ce membre ?', removeDesc: 'Ce membre perdra immédiatement l’accès à l’espace d’équipe.', transferTitle: 'Transférer la propriété ?', transferDesc: 'Le membre sélectionné deviendra propriétaire de l’équipe.', dissolveTitle: 'Dissoudre cette équipe ?', dissolveDesc: 'L’espace d’équipe vide sera dissous. Les données de facturation sont conservées.', confirm: 'Confirmer', inviteAccepted: 'Invitation acceptée. Bienvenue dans l’équipe !', inviteReady: 'Invitation créée. Partagez le code avec le membre.', setNickname: 'Ajoutez un pseudonyme pour être reconnu par votre équipe.', setNicknameHint: 'Visible uniquement par les membres de vos espaces de travail.', save: 'Enregistrer' },
  es: { leaveTitle: '¿Salir de este equipo?', leaveDesc: 'Perderás el acceso a este espacio hasta que el propietario te invite de nuevo.', removeTitle: '¿Eliminar a este miembro?', removeDesc: 'Este miembro perderá inmediatamente el acceso al espacio del equipo.', transferTitle: '¿Transferir la propiedad del equipo?', transferDesc: 'El miembro elegido pasará a ser el propietario del equipo.', dissolveTitle: '¿Disolver este equipo?', dissolveDesc: 'Se disolverá el espacio vacío del equipo. Los registros de facturación se conservan.', confirm: 'Confirmar', inviteAccepted: 'Invitación aceptada. ¡Bienvenido al equipo!', inviteReady: 'Invitación creada. Comparte el código con la persona.', setNickname: 'Añade un nombre para que tu equipo te reconozca', setNicknameHint: 'Solo lo verán los miembros de tus espacios de trabajo.', save: 'Guardar nombre' },
  pt: { leaveTitle: 'Sair desta equipa?', leaveDesc: 'Perderás o acesso a este espaço até o proprietário te convidar novamente.', removeTitle: 'Remover este membro?', removeDesc: 'Este membro perderá imediatamente o acesso ao espaço da equipa.', transferTitle: 'Transferir a propriedade da equipa?', transferDesc: 'O membro escolhido passará a ser o proprietário da equipa.', dissolveTitle: 'Dissolver esta equipa?', dissolveDesc: 'O espaço vazio da equipa será dissolvido. Os registos são conservados.', confirm: 'Confirmar', inviteAccepted: 'Convite aceite. Bem-vindo à equipa!', inviteReady: 'Convite criado. Partilha o código com a pessoa.', setNickname: 'Define um nome para a tua equipa te reconhecer', setNicknameHint: 'Visível apenas para membros dos teus espaços de trabalho.', save: 'Guardar nome' },
}

function AccountTeamPage() {
  const {
    language,
    dashboard,
    readOnlyViewAs,
    pendingInvite,
    clearPendingInvite,
    request,
    refresh,
    notifyChanged,
    switchSpace,
    updateSettingsLocal,
  } = useAccountWorkspace()
  const { confirm, confirmDialog } = useConfirm()
  const extra = TEAM_EXTRA[language] ?? TEAM_EXTRA.en!
  const copy = messages[language]
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)
  const { space, memberRows } = dashboard

  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteCode, setInviteCode] = useState(pendingInvite)
  const [issuedCode, setIssuedCode] = useState('')
  const [issuedHint, setIssuedHint] = useState('')
  const [nickname, setNickname] = useState('')
  const [savingNickname, setSavingNickname] = useState(false)
  const [copied, setCopied] = useState(false)
  const [busyAction, setBusyAction] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const teamKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (pendingInvite) {
      setInviteCode(pendingInvite)
      clearPendingInvite()
    }
  }, [pendingInvite, clearPendingInvite])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    const hashInvite = new URLSearchParams(url.hash.slice(1)).get('invite')?.trim()
    const queryInvite = url.searchParams.get('invite')?.trim()
    const found = hashInvite || queryInvite
    if (found) {
      setInviteCode(found)
      url.hash = ''
      url.searchParams.delete('invite')
      window.history.replaceState(window.history.state, '', url.pathname + url.search)
    }
  }, [])

  if (!space.teams) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          {copy.unavailable}
        </CardContent>
      </Card>
    )
  }

  const otherMembers = memberRows.filter(member => member.role === 'member')

  async function handleCreateTeam() {
    if (busyAction) return
    setBusyAction('create')
    setErrorMsg('')
    setStatusMsg('')
    try {
      teamKeyRef.current ??= randomIdempotencyKey()
      const created = await request<{ team?: string }>('team', { form: { key: teamKeyRef.current } })
      teamKeyRef.current = null
      if (created?.team) {
        await switchSpace(created.team)
      } else {
        await refresh()
      }
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusyAction('')
    }
  }

  async function handleAcceptInvite(event: FormEvent) {
    event.preventDefault()
    if (busyAction || !inviteCode.trim()) return
    setBusyAction('accept')
    setErrorMsg('')
    setStatusMsg('')
    try {
      const accepted = await request<{ ok?: boolean; accountId?: string }>('accept', { form: { invite: inviteCode.trim() } })
      setInviteCode('')
      toast.success(extra.inviteAccepted)
      if (accepted?.accountId) {
        await switchSpace(accepted.accountId)
      } else {
        await refresh()
      }
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusyAction('')
    }
  }

  async function handleSendInvite(event: FormEvent) {
    event.preventDefault()
    if (busyAction || !inviteEmail.trim()) return
    setBusyAction('invite')
    setErrorMsg('')
    setStatusMsg('')
    setIssuedCode('')
    setIssuedHint('')
    try {
      const res = await request<{ invite: string; emailed?: boolean }>('invite', {
        form: { email: inviteEmail.trim(), language },
      })
      setInviteEmail('')
      setIssuedCode(res.invite)
      setIssuedHint(res.emailed ? words.inviteEmailed : copy.invite)
      setCopied(false)
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusyAction('')
    }
  }

  async function handleCopyCode() {
    if (!issuedCode) return
    try {
      await navigator.clipboard.writeText(issuedCode)
      setCopied(true)
    } catch {
      // Clipboard optional.
    }
  }

  async function handleLeaveSelf() {
    if (busyAction) return
    const check = await confirm({ title: extra.leaveTitle, description: extra.leaveDesc, confirmLabel: extra.confirm, destructive: true })
    if (!check.confirmed) return
    setBusyAction('leave')
    setErrorMsg('')
    try {
      await request('leave', { form: {} })
      await notifyChanged()
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
      setBusyAction('')
    }
  }

  async function handleTransfer(memberId: string) {
    if (busyAction) return
    const check = await confirm({ title: extra.transferTitle, description: extra.transferDesc, confirmLabel: extra.confirm })
    if (!check.confirmed) return
    setBusyAction(`transfer-${memberId}`)
    setErrorMsg('')
    try {
      await request('team/transfer', { form: { member: memberId } })
      await refresh()
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusyAction('')
    }
  }

  async function handleRemove(memberId: string) {
    if (busyAction) return
    const check = await confirm({ title: extra.removeTitle, description: extra.removeDesc, confirmLabel: extra.confirm, destructive: true })
    if (!check.confirmed) return
    setBusyAction(`remove-${memberId}`)
    setErrorMsg('')
    try {
      await request('leave', { form: { member: memberId } })
      await refresh()
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusyAction('')
    }
  }

  async function handleDissolve() {
    if (busyAction) return
    const check = await confirm({ title: extra.dissolveTitle, description: extra.dissolveDesc, confirmLabel: extra.confirm, destructive: true })
    if (!check.confirmed) return
    setBusyAction('dissolve')
    setErrorMsg('')
    try {
      await request('team/dissolve', { form: {} })
      await notifyChanged()
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
      setBusyAction('')
    }
  }

  async function handleSaveNickname(event: FormEvent) {
    event.preventDefault()
    const name = nickname.trim()
    const profile = space.settings?.profile
    if (!profile || !name || savingNickname) return
    setSavingNickname(true)
    setErrorMsg('')
    try {
      const updated = await request<{ name: string; lowBalance: boolean; revision: number }>('profile', {
        form: { name, lowBalance: profile.lowBalance, revision: profile.revision },
      })
      updateSettingsLocal(prev => ({ ...prev, profile: updated }))
      setNickname('')
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setSavingNickname(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground">
            {copy.teamAccess}
          </h1>
          <p className="text-sm text-muted-foreground">{ui.teamSubtitle}</p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            disabled={Boolean(busyAction) || readOnlyViewAs}
            title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
            onClick={() => void handleCreateTeam()}
          >
            {busyAction === 'create' ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : readOnlyViewAs ? (
              <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
            ) : (
              <Plus className="size-4" aria-hidden="true" />
            )}
            <span>{copy.create}</span>
          </Button>
          {space.kind === 'team' && space.role === 'member' && (
            <Button
              type="button"
              variant="outline"
              disabled={Boolean(busyAction) || readOnlyViewAs}
              title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
              onClick={() => void handleLeaveSelf()}
            >
              {readOnlyViewAs ? <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" /> : null}
              {copy.leave}
            </Button>
          )}
        </div>
      </div>

      {statusMsg && (
        <div role="status" className="flex items-center gap-2 rounded-[var(--radius-card)] border border-success/30 bg-success/10 px-4 py-3 text-xs text-foreground">
          <CheckCircle2 className="size-4 text-success-ink" aria-hidden="true" />
          <span>{statusMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="flex items-center gap-2 rounded-[var(--radius-card)] border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive-ink">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {space.settings && !space.settings.profile.name.trim() && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{extra.setNickname}</CardTitle>
            <CardDescription>{extra.setNicknameHint}</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={event => void handleSaveNickname(event)} className="flex flex-wrap items-center gap-3">
              <Input
                value={nickname}
                maxLength={60}
                required
                placeholder={ui.teamUnnamedMember}
                className="max-w-xs flex-1"
                onChange={event => setNickname(event.target.value)}
              />
              <Button
                type="submit"
                variant="outline"
                disabled={savingNickname || !nickname.trim() || readOnlyViewAs}
                title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
              >
                {readOnlyViewAs ? <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" /> : null}
                {extra.save}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Current Space Status */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Users className="size-4 text-primary-ink" aria-hidden="true" />
              <span>{ui.teamCurrentSpace}</span>
            </CardTitle>
            <CardDescription>
              {copy[space.kind]}
              {space.kind === 'team' ? ` · ${space.accountId.slice(0, 8)}` : ''}
            </CardDescription>
          </div>
          <Badge variant="secondary">{words[space.role]}</Badge>
        </CardHeader>
      </Card>

      {/* Accept Invitation */}
      <Card>
        <CardHeader>
          <CardTitle>{copy.accept}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={event => void handleAcceptInvite(event)} className="flex flex-wrap items-center gap-3">
            <Input
              value={inviteCode}
              required
              placeholder={ui.inviteCodePlaceholder}
              className="max-w-md flex-1"
              onChange={event => setInviteCode(event.target.value)}
            />
            <Button
              type="submit"
              variant="outline"
              disabled={busyAction === 'accept' || !inviteCode.trim() || readOnlyViewAs}
              title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
            >
              {busyAction === 'accept' ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : readOnlyViewAs ? (
                <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
              ) : null}
              <span>{copy.accept}</span>
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Team Owner Controls */}
      {space.kind === 'team' && space.role === 'owner' && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <UserPlus className="size-4 text-primary-ink" aria-hidden="true" />
                <span>{copy.invite}</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={event => void handleSendInvite(event)} className="flex flex-wrap items-center gap-3">
                <Input
                  type="email"
                  required
                  value={inviteEmail}
                  placeholder={ui.invitePlaceholder}
                  className="max-w-md flex-1"
                  onChange={event => setInviteEmail(event.target.value)}
                />
                <Button
                  type="submit"
                  disabled={busyAction === 'invite' || readOnlyViewAs}
                  title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                >
                  {busyAction === 'invite' ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  ) : readOnlyViewAs ? (
                    <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  ) : null}
                  <span>{copy.invite}</span>
                </Button>
              </form>

              {issuedCode && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-border bg-muted/40 px-3.5 py-2.5 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-muted-foreground">{issuedHint}</div>
                    <output className="block break-all font-mono text-foreground">{issuedCode}</output>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => void handleCopyCode()}>
                    {copied ? <Check className="size-3.5 text-success-ink" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{ui.teamMembersHeading}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {otherMembers.length === 0 ? (
                <p className="text-sm text-muted-foreground">{ui.teamNoMembers}</p>
              ) : (
                <div className="divide-y divide-border/70">
                  {otherMembers.map(member => (
                    <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                          <span>{member.name?.trim() || ui.teamUnnamedMember}</span>
                          <Badge variant="secondary">{words.member}</Badge>
                        </div>
                        <code className="text-xs font-mono text-muted-foreground">{member.id.slice(0, 8)}</code>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={Boolean(busyAction) || readOnlyViewAs}
                          title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                          onClick={() => void handleTransfer(member.id)}
                        >
                          {readOnlyViewAs ? <Lock className="size-3 shrink-0 opacity-75" aria-hidden="true" /> : null}
                          {words.transferOwnership}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={Boolean(busyAction) || readOnlyViewAs}
                          title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                          onClick={() => void handleRemove(member.id)}
                          className="text-destructive-ink hover:text-destructive-ink"
                        >
                          {readOnlyViewAs ? <Lock className="size-3 shrink-0 opacity-75" aria-hidden="true" /> : null}
                          {copy.remove}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {otherMembers.length === 0 && (
                <div className="border-t border-border/70 pt-4">
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={Boolean(busyAction) || readOnlyViewAs}
                    title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                    onClick={() => void handleDissolve()}
                  >
                    {readOnlyViewAs ? (
                      <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                    ) : (
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{words.dissolveTeam}</span>
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
      {confirmDialog}
    </div>
  )
}
