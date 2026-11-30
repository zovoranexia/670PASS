import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import { renderWithIntl } from './utils';

const refresh = vi.fn();
const replace = vi.fn();
const auth = {
  status: 'authenticated' as 'authenticated' | 'anonymous',
  user: null as null | { permissions: string[]; mustChangePassword?: boolean },
  login: vi.fn(),
  can: (p: string) => auth.user?.permissions.includes(p) ?? false,
  canAny: (...p: string[]) => p.some((x) => auth.user?.permissions.includes(x)),
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => auth }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  return {
    ...actual,
    api: {
      ...actual.api,
      patch: vi.fn().mockResolvedValue({}),
      get: vi.fn().mockResolvedValue({}),
    },
  };
});
vi.mock('@/components/shell/app-shell', () => ({
  BrandMark: () => <span>brand</span>,
  useBranding: () => ({ data: { orgName: 'Test Org' } }),
}));

import { api, ApiError } from '@/lib/api';
import { ConfirmDialog } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { LanguageSwitcher } from '@/components/shell/topbar-widgets';
import LoginPage from '@/app/(public)/login/page';

beforeEach(() => {
  refresh.mockClear();
  replace.mockClear();
  auth.status = 'authenticated';
  auth.user = { permissions: ['person:read'] };
  auth.login.mockReset();
  vi.mocked(api.patch).mockClear();
  document.cookie = 'NEXT_LOCALE=; Max-Age=0; Path=/';
});

describe('LanguageSwitcher', () => {
  it('lists all four languages and marks the active one', () => {
    renderWithIntl(<LanguageSwitcher />, 'pt');
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'EN',
      'TET',
      'PT',
      'ID',
    ]);
    expect(screen.getByRole('button', { name: 'PT' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'EN' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('saves the choice in the cookie and the user profile, then refreshes', async () => {
    renderWithIntl(<LanguageSwitcher />, 'en');
    await userEvent.click(screen.getByRole('button', { name: 'TET' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(document.cookie).toContain('NEXT_LOCALE=tet');
    expect(api.patch).toHaveBeenCalledWith('/auth/profile', { language: 'tet' });
  });

  it('only sets the cookie when signed out (login page)', async () => {
    auth.status = 'anonymous';
    renderWithIntl(<LanguageSwitcher />, 'en');
    await userEvent.click(screen.getByRole('button', { name: 'ID' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(document.cookie).toContain('NEXT_LOCALE=id');
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('does nothing when the active language is clicked', async () => {
    renderWithIntl(<LanguageSwitcher />, 'en');
    await userEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('ConfirmDialog', () => {
  it('requires a reason of the minimum length before confirming', async () => {
    const onConfirm = vi.fn();
    renderWithIntl(
      <ConfirmDialog
        open
        onOpenChange={() => undefined}
        title="Reject card"
        confirmLabel="Reject"
        destructive
        reason={{ label: 'Reason', minLength: 5 }}
        onConfirm={onConfirm}
      />,
    );
    const confirm = screen.getByRole('button', { name: 'Reject' });
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Reason'), 'abc');
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Reason'), 'def  ');
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith('abcdef');
  });

  it('confirms immediately when no reason is needed', async () => {
    const onConfirm = vi.fn();
    renderWithIntl(
      <ConfirmDialog open onOpenChange={() => undefined} title="Delete?" onConfirm={onConfirm} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(onConfirm).toHaveBeenCalledWith(undefined);
  });
});

describe('RequirePermission', () => {
  it('renders children only for users holding one of the permissions', () => {
    const { unmount } = renderWithIntl(
      <RequirePermission any={['person:read']}>
        <p>secret page</p>
      </RequirePermission>,
    );
    expect(screen.getByText('secret page')).toBeInTheDocument();
    unmount();
    renderWithIntl(
      <RequirePermission any={['audit:read']}>
        <p>secret page</p>
      </RequirePermission>,
    );
    expect(screen.queryByText('secret page')).not.toBeInTheDocument();
    expect(screen.getByText(/permission|access/i)).toBeInTheDocument();
  });
});

describe('Login page', () => {
  it('validates required fields with localised messages', async () => {
    auth.status = 'anonymous';
    renderWithIntl(<LoginPage />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('asks for the authentication code when MFA is required, then signs in', async () => {
    auth.status = 'anonymous';
    auth.login
      .mockRejectedValueOnce(new ApiError(401, 'MFA_REQUIRED', 'Enter code'))
      .mockResolvedValueOnce({ permissions: [] });
    renderWithIntl(<LoginPage />);

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Secret-pass-1!' } });
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    const code = await screen.findByLabelText('Authentication code');
    await userEvent.type(code, '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(auth.login).toHaveBeenCalledTimes(2));
    expect(auth.login).toHaveBeenLastCalledWith({
      username: 'admin',
      password: 'Secret-pass-1!',
      totpCode: '123456',
    });
  });

  it('shows the server message for wrong credentials', async () => {
    auth.status = 'anonymous';
    auth.login.mockRejectedValueOnce(
      new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password.'),
    );
    renderWithIntl(<LoginPage />);
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'admin' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } });
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Invalid username or password.')).toBeInTheDocument();
  });
});
