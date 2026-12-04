import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Me, stopImpersonation } from './api';
import { fmt, t } from './i18n';

// Shown on every page while an admin is signed in as this user; driven by `me.impersonation` from the server.
// `go` is the hard navigation (injectable for tests): a reload, so nothing cached for the user survives the return.
export default function ImpersonationBanner({ me, go = (url: string) => window.location.assign(url) }: { me: Me; go?: (url: string) => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const expiresAt = me.impersonation?.expiresAt;
  // At expiry nothing of the user's account may stay on screen: drop the cache and reload into the admin console
  // (the server ends the row and clears the cookie on the next request).
  useEffect(() => {
    if (!expiresAt) return;
    // setTimeout fires at once past 2^31-1 ms, so the delay is clamped (a support session is 30 minutes anyway).
    const timer = setTimeout(() => {
      qc.clear();
      go('/admin');
    }, Math.min(2 ** 31 - 1, Math.max(0, new Date(expiresAt).getTime() - Date.now())));
    return () => clearTimeout(timer);
  }, [expiresAt, qc, go]);
  if (!me.impersonation) return null;

  async function back() {
    setBusy(true);
    setError('');
    try {
      await stopImpersonation();
      qc.clear();
      go(`/admin/users/${me.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div role="alert" className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-2xl border-2 border-[#7A2E00] bg-[#FFB020] px-4 py-3 text-[15px] text-black shadow-md">
      <p>
        <strong>{t('impersonation.signedInAs', { email: me.impersonation.subjectEmail })}</strong>{' '}
        <span>{t('impersonation.until', { time: fmt.date(me.impersonation.expiresAt) })}</span>
        {error && <span className="block font-semibold text-[#7A0000]">{error}</span>}
      </p>
      <button onClick={back} disabled={busy} className="rounded-full bg-black px-4 py-2.5 font-semibold text-white disabled:opacity-60">
        {t('impersonation.return')}
      </button>
    </div>
  );
}
