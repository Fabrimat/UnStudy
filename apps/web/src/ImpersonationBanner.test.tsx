import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from './api';
import ImpersonationBanner from './ImpersonationBanner';

const base: Me = { id: 'u1', email: 'user@example.com', name: null, balance: 7, preferences: {}, role: 'user', legal: { pending: [] }, impersonation: null };
const impersonating: Me = { ...base, impersonation: { actorEmail: 'admin@example.com', subjectEmail: 'user@example.com', expiresAt: '2030-01-01T10:30:00.000Z' } };

const renderBanner = (me: Me, go = vi.fn()) => {
  const qc = new QueryClient();
  qc.setQueryData(['me'], me);
  render(<QueryClientProvider client={qc}><ImpersonationBanner me={me} go={go} /></QueryClientProvider>);
  return { qc, go };
};

describe('ImpersonationBanner', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders nothing outside support access', () => {
    renderBanner(base);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows who the admin is signed in as', () => {
    renderBanner(impersonating);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('You are signed in as user@example.com.');
    expect(screen.getByRole('button', { name: 'Return to your account' })).toBeTruthy();
  });

  it('return calls the stop endpoint, clears the cache and goes back to the admin page', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const { qc, go } = renderBanner(impersonating);
    fireEvent.click(screen.getByRole('button', { name: 'Return to your account' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('/admin/users/u1'));
    expect(fetch).toHaveBeenCalledWith('/api/auth/impersonation/stop', expect.objectContaining({ method: 'POST' }));
    expect(qc.getQueryData(['me'])).toBeUndefined();
  });

  it('at expiry clears the cache and reloads into the admin console', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T10:00:00.000Z'));
      const qc = new QueryClient();
      const clear = vi.spyOn(qc, 'clear');
      const go = vi.fn();
      render(<QueryClientProvider client={qc}><ImpersonationBanner me={impersonating} go={go} /></QueryClientProvider>); // expires 10:30
      vi.advanceTimersByTime(29 * 60_000);
      expect(go).not.toHaveBeenCalled();
      expect(clear).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60_000);
      expect(go).toHaveBeenCalledWith('/admin');
      expect(clear).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays put and shows the error when stopping fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Bad origin' }), { status: 403 })));
    const { go } = renderBanner(impersonating);
    fireEvent.click(screen.getByRole('button', { name: 'Return to your account' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Bad origin'));
    expect(go).not.toHaveBeenCalled();
  });
});
