// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Profile from '@/app/components/Profile';

const { auth } = vi.hoisted(() => ({
  auth: { user: { sub: 'account-one', name: 'First User', email: 'first@example.test' } },
}));

vi.mock('@auth0/nextjs-auth0/client', () => ({
  useUser: () => ({ user: auth.user, isLoading: false }),
}));
vi.mock('@/client/fraud/clientData', () => ({
  buildClientPayload: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/app/components/auth/hmrcAccountLinkButton', () => ({ default: () => null }));
vi.mock('@/app/components/ui/account/BusinessButton', () => ({
  default: ({ nino }: { nino: string }) => <span>Business for {nino}</span>,
}));

const ok = (body: unknown) => ({ ok: true, json: async () => body });

describe('Profile account lookup', () => {
  afterEach(() => {
    cleanup();
    auth.user = { sub: 'account-one', name: 'First User', email: 'first@example.test' };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses the stored number for the business list without writing it back', async () => {
    const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
      if (url === '/api/db' && options?.method === 'GET') return ok({ ni_number: 'AB123456C' });
      if (url === '/api/cookies') return ok({});
      if (url.includes('businessList')) return ok({ listOfBusinesses: [{ businessId: 'business' }] });
      throw new Error('Unexpected request');
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<Profile hmrcConnected />);

    expect(await screen.findByText('Business for AB123456C')).toBeInTheDocument();
    expect(screen.getByLabelText('National Insurance number')).toHaveValue('AB123456C');
    expect(fetchMock).toHaveBeenCalledWith('/api/db', expect.objectContaining({ method: 'GET', cache: 'no-store' }));
    expect(fetchMock).not.toHaveBeenCalledWith('/api/db', expect.objectContaining({ method: 'POST' }));
    const businessRequest = fetchMock.mock.calls.find(([url]) => url.includes('businessList'));
    expect(JSON.parse(String(businessRequest?.[1]?.body)).nino).toBe('AB123456C');
  });

  it('allows an explicit save when no number is stored', async () => {
    const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
      if (url === '/api/db' && options?.method === 'GET') return ok({ ni_number: null });
      if (url === '/api/db' && options?.method === 'POST') return ok({ success: true });
      if (url === '/api/cookies') return ok({});
      if (url.includes('businessList')) return ok({ listOfBusinesses: [{ businessId: 'business' }] });
      throw new Error('Unexpected request');
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<Profile hmrcConnected />);

    const input = screen.getByLabelText('National Insurance number');
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: 'CD123456A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save National Insurance number' }));
    expect(await screen.findByText('Business for CD123456A')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/db', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ nino: 'CD123456A', onlyIfMissing: true }),
    }));
  });

  it('asks the user to refresh if another session has saved a number', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      if (url === '/api/db' && options?.method === 'GET') return ok({ ni_number: null });
      if (url === '/api/db' && options?.method === 'POST') return { ok: false, status: 409 };
      if (url === '/api/cookies') return ok({});
      throw new Error('Unexpected request');
    }));

    render(<Profile hmrcConnected />);
    const input = screen.getByLabelText('National Insurance number');
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: 'CD123456A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save National Insurance number' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('account details have changed');
  });

  it('clears the previous account and ignores its delayed lookup after an account switch', async () => {
    let resolveFirst!: (value: ReturnType<typeof ok>) => void;
    const first = new Promise<ReturnType<typeof ok>>((resolve) => { resolveFirst = resolve; });
    let dbCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/db') return ++dbCalls === 1 ? first : ok({ ni_number: 'CD123456A' });
      if (url === '/api/cookies') return ok({});
      if (url.includes('businessList')) return ok({ listOfBusinesses: [{ businessId: 'business' }] });
      throw new Error('Unexpected request');
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<Profile hmrcConnected />);
    auth.user = { sub: 'account-two', name: 'Second User', email: 'second@example.test' };
    rerender(<Profile hmrcConnected />);
    expect(await screen.findByText('Business for CD123456A')).toBeInTheDocument();
    resolveFirst(ok({ ni_number: 'AB123456C' }));
    await waitFor(() => expect(screen.getByLabelText('National Insurance number')).toHaveValue('CD123456A'));
    expect(screen.queryByText('Business for AB123456C')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('does not show the previous account while the new account is loading', async () => {
    let dbCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/db') {
        if (++dbCalls === 1) return ok({ ni_number: 'AB123456C' });
        return new Promise<ReturnType<typeof ok>>(() => {});
      }
      if (url === '/api/cookies') return ok({});
      if (url.includes('businessList')) return ok({ listOfBusinesses: [{ businessId: 'business' }] });
      throw new Error('Unexpected request');
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<Profile hmrcConnected />);
    expect(await screen.findByText('Business for AB123456C')).toBeInTheDocument();
    auth.user = { sub: 'account-two', name: 'Second User', email: 'second@example.test' };
    rerender(<Profile hmrcConnected />);
    expect(screen.queryByText('Business for AB123456C')).not.toBeInTheDocument();
    expect(screen.getByLabelText('National Insurance number')).toHaveValue('');
    expect(screen.getByLabelText('National Insurance number')).toBeDisabled();
  });

  it('blocks editing and displays an error if the account lookup fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url === '/api/db' ? { ok: false, status: 500 } : ok({}),
    ));

    render(<Profile hmrcConnected />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load your account details');
    expect(screen.getByLabelText('National Insurance number')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save National Insurance number' })).toBeDisabled();
  });
});
