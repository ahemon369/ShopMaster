'use client';

import { PERMISSIONS } from '@shopmaster/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { z } from 'zod';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type Member, type RoleInfo } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { useProtected } from '@/lib/use-protected';
import { formatDhakaDate } from '../../../lib/datetime';

const selectClass =
  'flex h-9 rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const inviteSchema = z.object({
  email: z.string().email('Enter a valid email'),
  roleId: z.string().min(1, 'Choose a role'),
});

/**
 * Members & invitations (Phase 5): invite employees with a role + branch
 * assignment, change roles/branches/status, revoke pending invitations.
 * API enforces user.manage, last-Owner and Owner-grant protections.
 */
export default function MembersPage() {
  const { t } = useLang();
  const ready = useProtected();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inviteForm, setInviteForm] = useState({
    email: '',
    roleId: '',
    branchIds: [] as string[],
  });
  const [drafts, setDrafts] = useState<Record<string, { roleId: string; branchIds: string[] }>>({});
  const [roleForm, setRoleForm] = useState<{
    id: string | null;
    name: string;
    permissions: string[];
  }>({ id: null, name: '', permissions: [] });
  const [confirmDeleteRoleId, setConfirmDeleteRoleId] = useState<string | null>(null);

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: ready });
  const members = useQuery({ queryKey: ['members'], queryFn: api.members, enabled: ready });
  const roles = useQuery({ queryKey: ['roles'], queryFn: api.roles, enabled: ready });
  const branches = useQuery({ queryKey: ['branches'], queryFn: api.branches, enabled: ready });
  const invitations = useQuery({
    queryKey: ['invitations'],
    queryFn: api.invitations,
    enabled: ready,
  });

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['members'] });
    await queryClient.invalidateQueries({ queryKey: ['invitations'] });
    await queryClient.invalidateQueries({ queryKey: ['roles'] });
  };
  const onError = (err: unknown) => setError((err as Error).message);

  const invite = useMutation({
    mutationFn: () => api.inviteMember(inviteForm),
    onSuccess: async (data) => {
      setError(null);
      setNotice(
        data.devInvitationToken
          ? `${t('members.invitationCreatedDev')} ${data.devInvitationToken} (open /accept-invitation?token=…)`
          : `${t('members.invitationSentTo')} ${data.email}.`,
      );
      setInviteForm({ email: '', roleId: '', branchIds: [] });
      await invalidate();
    },
    onError,
  });

  const updateMember = useMutation({
    mutationFn: (input: {
      membershipId: string;
      roleId?: string;
      branchIds?: string[];
      status?: 'ACTIVE' | 'DISABLED';
    }) => api.updateMember(input.membershipId, input),
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError,
  });

  const saveRole = useMutation({
    mutationFn: () =>
      roleForm.id
        ? api.updateRole(roleForm.id, { name: roleForm.name, permissions: roleForm.permissions })
        : api.createRole({ name: roleForm.name, permissions: roleForm.permissions }),
    onSuccess: async (role) => {
      setError(null);
      setNotice(
        roleForm.id
          ? `${t('members.roleWord')} "${role.label}" ${t('members.updatedSuffix')}`
          : `${t('members.roleWord')} "${role.label}" ${t('members.createdSuffix')}`,
      );
      setRoleForm({ id: null, name: '', permissions: [] });
      await invalidate();
    },
    onError,
  });

  const deleteRole = useMutation({
    mutationFn: (id: string) => api.deleteRole(id),
    onSuccess: async () => {
      setError(null);
      setNotice(t('members.roleDeleted'));
      setConfirmDeleteRoleId(null);
      await invalidate();
    },
    onError,
  });

  function editRole(role: RoleInfo, duplicate: boolean) {
    setRoleForm({
      id: duplicate ? null : role.id,
      name: duplicate ? `${role.label} copy` : role.label,
      permissions: [...role.permissions],
    });
    setNotice(
      duplicate
        ? `${t('members.duplicating')} "${role.label}" ${t('members.duplicatingHint')}`
        : `${t('members.editing')} "${role.label}".`,
    );
  }

  function togglePermission(key: string) {
    setRoleForm((f) => ({
      ...f,
      permissions: f.permissions.includes(key)
        ? f.permissions.filter((p) => p !== key)
        : [...f.permissions, key],
    }));
  }

  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeInvitation(id),
    onSuccess: invalidate,
    onError,
  });

  function toggleBranch(list: string[], branchId: string): string[] {
    return list.includes(branchId) ? list.filter((b) => b !== branchId) : [...list, branchId];
  }

  function draftFor(member: Member) {
    return drafts[member.membershipId] ?? { roleId: member.roleId, branchIds: member.branchIds };
  }

  function onInvite(event: FormEvent) {
    event.preventDefault();
    const parsed = inviteSchema.safeParse(inviteForm);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the form');
      return;
    }
    invite.mutate();
  }

  const branchCheckboxes = (selected: string[], onChange: (next: string[]) => void) => (
    <div className="flex flex-wrap gap-3">
      {(branches.data ?? []).map((branch) => (
        <label key={branch.id} className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={selected.includes(branch.id)}
            onChange={() => onChange(toggleBranch(selected, branch.id))}
          />
          {branch.name}
        </label>
      ))}
      <span className="text-xs text-muted-foreground">{t('members.noneSelectedAllBranches')}</span>
    </div>
  );

  // The API blocks disabling yourself and disabling/demoting the last
  // active Owner — mirror that here so the button is never offered enabled
  // for an action that can only fail (QA: signed-in owner could click it).
  const activeOwnerCount = (members.data ?? []).filter(
    (m) => m.role === 'OWNER' && m.isActive,
  ).length;
  const cannotDisable = (member: Member): string | null => {
    if (!member.isActive) return null;
    if (me.data && member.user.id === me.data.user.id)
      return 'You cannot disable your own account.';
    if (member.role === 'OWNER' && activeOwnerCount <= 1)
      return 'The last active owner cannot be disabled.';
    return null;
  };

  return (
    <AppShell>
      <section className="rounded-lg border bg-card p-5">
        <h1 className="text-lg font-semibold">{t('nav.members')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('members.subtitle')}</p>
        {error && (
          <p
            role="alert"
            className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        )}
        {notice && (
          <p className="mt-4 break-all rounded-md bg-primary/10 px-3 py-2 text-sm text-primary">
            {notice}
          </p>
        )}

        <ul className="mt-5 divide-y">
          {(members.data ?? []).map((member) => {
            const draft = draftFor(member);
            const dirty =
              draft.roleId !== member.roleId ||
              JSON.stringify([...draft.branchIds].sort()) !==
                JSON.stringify([...member.branchIds].sort());
            const disableBlockedReason = cannotDisable(member);
            return (
              <li key={member.membershipId} className="space-y-3 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">
                      {member.user.fullName}
                      {!member.isActive && (
                        <span className="ml-2 rounded-full bg-destructive/10 px-2.5 py-1 text-xs font-medium text-destructive">
                          {t('members.disabled')}
                        </span>
                      )}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {member.user.email} · {member.roleLabel}
                      {member.branches.length
                        ? ` · ${member.branches.map((b) => b.name).join(', ')}`
                        : ` · ${t('members.allBranches')}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="sr-only" htmlFor={`role-${member.membershipId}`}>
                      {t('members.roleFor')} {member.user.fullName}
                    </label>
                    <select
                      id={`role-${member.membershipId}`}
                      className={selectClass}
                      value={draft.roleId}
                      onChange={(e) =>
                        setDrafts((d) => ({
                          ...d,
                          [member.membershipId]: { ...draft, roleId: e.target.value },
                        }))
                      }
                    >
                      {(roles.data ?? []).map((role) => (
                        <option key={role.id} value={role.id}>
                          {role.label}
                        </option>
                      ))}
                    </select>
                    <Button
                      size="sm"
                      disabled={!dirty || updateMember.isPending}
                      onClick={() =>
                        updateMember.mutate({
                          membershipId: member.membershipId,
                          roleId: draft.roleId,
                          branchIds: draft.branchIds,
                        })
                      }
                    >
                      {t('members.save')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={updateMember.isPending || Boolean(disableBlockedReason)}
                      title={disableBlockedReason ?? undefined}
                      onClick={() =>
                        updateMember.mutate({
                          membershipId: member.membershipId,
                          status: member.isActive ? 'DISABLED' : 'ACTIVE',
                        })
                      }
                    >
                      {member.isActive ? t('members.disable') : t('members.enable')}
                    </Button>
                  </div>
                </div>
                {branchCheckboxes(draft.branchIds, (next) =>
                  setDrafts((d) => ({
                    ...d,
                    [member.membershipId]: { ...draft, branchIds: next },
                  })),
                )}
              </li>
            );
          })}
          {members.isLoading && (
            <li className="py-4 text-sm text-muted-foreground">{t('members.loading')}</li>
          )}
          {members.isError && (
            <li className="py-4 text-sm text-destructive">
              {(members.error as Error).message} ({t('members.permissionHint')})
            </li>
          )}
        </ul>
      </section>

      <section className="rounded-lg border bg-card p-5">
        <h2 className="font-semibold">{t('members.rolesPermissions')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('members.rolesDesc')}</p>
        {roles.isLoading && (
          <p className="mt-3 text-sm text-muted-foreground">{t('members.loading')}</p>
        )}
        {roles.isError && (
          <p className="mt-3 text-sm text-destructive">
            {(roles.error as Error).message}{' '}
            <button type="button" className="underline" onClick={() => roles.refetch()}>
              {t('notifications.retry')}
            </button>
          </p>
        )}
        <ul className="mt-4 divide-y">
          {(roles.data ?? []).map((role) => (
            <li key={role.id} className="flex flex-wrap items-center gap-2 py-3">
              <span className="min-w-48 flex-1">
                <span className="block font-medium">
                  {role.label}{' '}
                  <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs font-normal">
                    {role.isSystem ? t('members.system') : t('members.custom')}
                  </span>
                </span>
                <span className="block text-xs text-muted-foreground">
                  {role.permissions.length} {t('members.permissionsWord')} · {role.memberCount}{' '}
                  {t('members.memberCountSuffix')}
                </span>
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => editRole(role, true)}
              >
                {t('members.duplicate')}
              </Button>
              {!role.isSystem ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => editRole(role, false)}
                  >
                    {t('members.edit')}
                  </Button>
                  {confirmDeleteRoleId === role.id ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={deleteRole.isPending}
                        onClick={() => deleteRole.mutate(role.id)}
                      >
                        {t('members.yesDelete')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmDeleteRoleId(null)}
                      >
                        {t('members.cancel')}
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmDeleteRoleId(role.id)}
                    >
                      {t('members.delete')}
                    </Button>
                  )}
                </>
              ) : null}
            </li>
          ))}
        </ul>

        <form
          className="mt-5 space-y-4 rounded-lg border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (roleForm.name.trim().length < 2) {
              setError(t('members.roleNameTooShort'));
              return;
            }
            if (roleForm.permissions.length === 0) {
              setError(t('members.selectPermission'));
              return;
            }
            saveRole.mutate();
          }}
        >
          <h3 className="font-medium">
            {roleForm.id ? t('members.editCustomRole') : t('members.createCustomRole')}
          </h3>
          <div className="space-y-2">
            <Label htmlFor="role-name">{t('members.roleName')}</Label>
            <Input
              id="role-name"
              placeholder={t('members.roleNamePh')}
              value={roleForm.name}
              onChange={(e) => setRoleForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>
          <div className="space-y-3">
            {Object.entries(
              PERMISSIONS.reduce<Record<string, string[]>>((acc, key) => {
                const group = key.split('.')[0]!;
                (acc[group] ??= []).push(key);
                return acc;
              }, {}),
            ).map(([group, keys]) => (
              <fieldset key={group}>
                <legend className="text-sm font-medium capitalize">{group}</legend>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1.5">
                  {keys.map((key) => (
                    <label key={key} className="flex items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={roleForm.permissions.includes(key)}
                        onChange={() => togglePermission(key)}
                      />
                      {key}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={saveRole.isPending}>
              {saveRole.isPending
                ? t('members.saving')
                : roleForm.id
                  ? t('members.saveRole')
                  : `${t('members.createRole')} (${roleForm.permissions.length} ${t('members.permissionsWord')})`}
            </Button>
            {roleForm.id || roleForm.name ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRoleForm({ id: null, name: '', permissions: [] })}
              >
                {t('members.clear')}
              </Button>
            ) : null}
          </div>
        </form>
      </section>

      <section className="rounded-lg border bg-card p-5">
        <h2 className="font-semibold">{t('members.inviteEmployee')}</h2>
        <form onSubmit={onInvite} className="mt-4 space-y-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="invite-email">{t('members.email')}</Label>
              <Input
                id="invite-email"
                type="email"
                placeholder="cashier@yourshop.example"
                value={inviteForm.email}
                onChange={(e) => setInviteForm((f) => ({ ...f, email: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="invite-role">{t('members.role')}</Label>
              <select
                id="invite-role"
                className={`${selectClass} h-10 w-full`}
                value={inviteForm.roleId}
                disabled={roles.isLoading || roles.isError}
                onChange={(e) => setInviteForm((f) => ({ ...f, roleId: e.target.value }))}
              >
                <option value="">
                  {roles.isLoading ? t('members.loading') : t('members.chooseRole')}
                </option>
                {(roles.data ?? []).map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.label}
                  </option>
                ))}
              </select>
              {roles.isError && (
                <p className="text-sm text-destructive">
                  {(roles.error as Error).message}{' '}
                  <button type="button" className="underline" onClick={() => roles.refetch()}>
                    {t('notifications.retry')}
                  </button>
                </p>
              )}
            </div>
          </div>
          <div className="space-y-2">
            <Label>{t('nav.branches')}</Label>
            {branchCheckboxes(inviteForm.branchIds, (next) =>
              setInviteForm((f) => ({ ...f, branchIds: next })),
            )}
          </div>
          <Button type="submit" disabled={invite.isPending}>
            {invite.isPending ? t('members.inviting') : t('members.sendInvitation')}
          </Button>
        </form>

        {(invitations.data ?? []).length > 0 && (
          <>
            <h3 className="mt-8 font-medium">{t('members.pendingInvitations')}</h3>
            <ul className="mt-3 divide-y">
              {(invitations.data ?? []).map((invitation) => (
                <li
                  key={invitation.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div>
                    <p className="font-medium">{invitation.email}</p>
                    <p className="text-sm text-muted-foreground">
                      {invitation.roleLabel} · {t('members.expires')}{' '}
                      {formatDhakaDate(invitation.expiresAt)}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => revoke.mutate(invitation.id)}
                    disabled={revoke.isPending}
                  >
                    {t('members.revoke')}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </AppShell>
  );
}
