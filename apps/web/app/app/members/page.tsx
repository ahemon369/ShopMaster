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
import { useProtected } from '@/lib/use-protected';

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
  const [roleForm, setRoleForm] = useState<{ id: string | null; name: string; permissions: string[] }>(
    { id: null, name: '', permissions: [] },
  );
  const [confirmDeleteRoleId, setConfirmDeleteRoleId] = useState<string | null>(null);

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
          ? `Invitation created. Dev accept link token: ${data.devInvitationToken} (open /accept-invitation?token=…)`
          : `Invitation sent to ${data.email}.`,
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
      setNotice(roleForm.id ? `Role "${role.label}" updated.` : `Role "${role.label}" created.`);
      setRoleForm({ id: null, name: '', permissions: [] });
      await invalidate();
    },
    onError,
  });

  const deleteRole = useMutation({
    mutationFn: (id: string) => api.deleteRole(id),
    onSuccess: async () => {
      setError(null);
      setNotice('Role deleted.');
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
        ? `Duplicating "${role.label}" — rename and adjust permissions, then create.`
        : `Editing "${role.label}".`,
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
      <span className="text-xs text-muted-foreground">(none selected = all branches)</span>
    </div>
  );

  return (
    <AppShell>
      <section className="rounded-lg border bg-card p-5">
        <h1 className="text-lg font-semibold">Members</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          People with access to this business, their role and branch assignment.
        </p>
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
            return (
              <li key={member.membershipId} className="space-y-3 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">
                      {member.user.fullName}
                      {!member.isActive && (
                        <span className="ml-2 rounded-full bg-destructive/10 px-2.5 py-1 text-xs font-medium text-destructive">
                          Disabled
                        </span>
                      )}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {member.user.email} · {member.roleLabel}
                      {member.branches.length
                        ? ` · ${member.branches.map((b) => b.name).join(', ')}`
                        : ' · all branches'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="sr-only" htmlFor={`role-${member.membershipId}`}>
                      Role for {member.user.fullName}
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
                      Save
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={updateMember.isPending}
                      onClick={() =>
                        updateMember.mutate({
                          membershipId: member.membershipId,
                          status: member.isActive ? 'DISABLED' : 'ACTIVE',
                        })
                      }
                    >
                      {member.isActive ? 'Disable' : 'Enable'}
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
          {members.isLoading && <li className="py-4 text-sm text-muted-foreground">Loading…</li>}
          {members.isError && (
            <li className="py-4 text-sm text-destructive">
              {(members.error as Error).message} (members management needs the user.manage
              permission)
            </li>
          )}
        </ul>
      </section>


      <section className="rounded-lg border bg-card p-5">
        <h2 className="font-semibold">Roles &amp; permissions</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          System roles are read-only — duplicate one to customize. Custom roles can be assigned
          when inviting or editing a member. You cannot grant a permission you do not hold.
        </p>
        <ul className="mt-4 divide-y">
          {(roles.data ?? []).map((role) => (
            <li key={role.id} className="flex flex-wrap items-center gap-2 py-3">
              <span className="min-w-48 flex-1">
                <span className="block font-medium">
                  {role.label}{' '}
                  <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs font-normal">
                    {role.isSystem ? 'System' : 'Custom'}
                  </span>
                </span>
                <span className="block text-xs text-muted-foreground">
                  {role.permissions.length} permissions · {role.memberCount} member(s)
                </span>
              </span>
              <Button type="button" size="sm" variant="outline" onClick={() => editRole(role, true)}>
                Duplicate
              </Button>
              {!role.isSystem ? (
                <>
                  <Button type="button" size="sm" variant="outline" onClick={() => editRole(role, false)}>
                    Edit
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
                        Yes, delete
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmDeleteRoleId(null)}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmDeleteRoleId(role.id)}
                    >
                      Delete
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
              setError('Role name must be at least 2 characters');
              return;
            }
            if (roleForm.permissions.length === 0) {
              setError('Select at least one permission');
              return;
            }
            saveRole.mutate();
          }}
        >
          <h3 className="font-medium">{roleForm.id ? 'Edit custom role' : 'Create custom role'}</h3>
          <div className="space-y-2">
            <Label htmlFor="role-name">Role name</Label>
            <Input
              id="role-name"
              placeholder="e.g. Senior Cashier"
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
                ? 'Saving…'
                : roleForm.id
                  ? 'Save role'
                  : `Create role (${roleForm.permissions.length} permissions)`}
            </Button>
            {roleForm.id || roleForm.name ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRoleForm({ id: null, name: '', permissions: [] })}
              >
                Clear
              </Button>
            ) : null}
          </div>
        </form>
      </section>

      <section className="rounded-lg border bg-card p-5">
        <h2 className="font-semibold">Invite an employee</h2>
        <form onSubmit={onInvite} className="mt-4 space-y-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="invite-email">Email</Label>
              <Input
                id="invite-email"
                type="email"
                placeholder="cashier@yourshop.example"
                value={inviteForm.email}
                onChange={(e) => setInviteForm((f) => ({ ...f, email: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="invite-role">Role</Label>
              <select
                id="invite-role"
                className={`${selectClass} h-10 w-full`}
                value={inviteForm.roleId}
                onChange={(e) => setInviteForm((f) => ({ ...f, roleId: e.target.value }))}
              >
                <option value="">Choose a role…</option>
                {(roles.data ?? []).map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-2">
            <Label>Branches</Label>
            {branchCheckboxes(inviteForm.branchIds, (next) =>
              setInviteForm((f) => ({ ...f, branchIds: next })),
            )}
          </div>
          <Button type="submit" disabled={invite.isPending}>
            {invite.isPending ? 'Inviting…' : 'Send invitation'}
          </Button>
        </form>

        {(invitations.data ?? []).length > 0 && (
          <>
            <h3 className="mt-8 font-medium">Pending invitations</h3>
            <ul className="mt-3 divide-y">
              {(invitations.data ?? []).map((invitation) => (
                <li
                  key={invitation.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div>
                    <p className="font-medium">{invitation.email}</p>
                    <p className="text-sm text-muted-foreground">
                      {invitation.roleLabel} · expires{' '}
                      {new Date(invitation.expiresAt).toLocaleDateString()}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => revoke.mutate(invitation.id)}
                    disabled={revoke.isPending}
                  >
                    Revoke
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
