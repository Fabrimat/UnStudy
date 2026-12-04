import { Link } from 'react-router';
import Pager from '../../Pager';
import Select from '../../Select';
import { t } from '../../i18n';
import { AuditAction, useAdminAudit } from '../../api';
import { Err, fmtDate, Table, useFilters } from './ui';

const ACTIONS = ['impersonation.start', 'impersonation.end', 'impersonation.write', 'impersonation.result', 'impersonation.read', 'impersonation.denied'] as const;
const actionLabel = (a: AuditAction) => t(`admin.audit.actions.${a.split('.')[1] as 'start' | 'end' | 'write' | 'result' | 'read' | 'denied'}`);
const OPTIONS = [['', t('admin.audit.allActions')], ...ACTIONS.map((a) => [a, actionLabel(a)] as const)] as const;

// Support-access trail: start, end, each change (a row before it runs, then its result), summary reads and refusals.
export default function AdminAudit() {
  const f = useFilters();
  const filters = { subjectId: f.get('subjectId'), actorId: f.get('actorId'), action: f.get('action'), page: f.page };
  const audit = useAdminAudit(filters);
  return (
    <section className="space-y-4">
      <h1 className="text-xl font-semibold">{t('admin.nav.audit')}</h1>
      <p className="text-sm text-gray-600">{t('admin.audit.intro')}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Select label={t('admin.audit.action')} value={filters.action} onChange={(v) => f.set({ action: v })} options={OPTIONS} />
      </div>
      {(filters.subjectId || filters.actorId) && (
        <p className="text-sm">
          {filters.subjectId && <>{t('admin.common.user')}: <Link className="underline" to={`/admin/users/${filters.subjectId}`}>{filters.subjectId}</Link>{' '}<button className="underline" onClick={() => f.set({ subjectId: '' })}>{t('admin.common.remove')}</button>{' · '}</>}
          {filters.actorId && <>{t('admin.users.admin')}: <Link className="underline" to={`/admin/users/${filters.actorId}`}>{filters.actorId}</Link>{' '}<button className="underline" onClick={() => f.set({ actorId: '' })}>{t('admin.common.remove')}</button></>}
        </p>
      )}
      <Err error={audit.error} />
      <Table
        head={[t('common.date'), t('admin.audit.action'), t('admin.users.admin'), t('admin.common.user'), t('admin.audit.method'), t('admin.audit.path'), t('common.status'), t('admin.audit.detail')]}
        empty={audit.data?.items.length === 0 ? t('admin.audit.none') : undefined}
      >
        {audit.data?.items.map((r) => (
          <tr key={r.id} data-testid="audit-row" className={r.action === 'impersonation.denied' ? 'text-red-700' : ''}>
            <td className="p-2">{fmtDate(r.createdAt)}</td>
            <td className="p-2">{actionLabel(r.action)}</td>
            <td className="p-2"><Link className="underline" to={`/admin/users/${r.actor.id}`}>{r.actor.email}</Link></td>
            <td className="p-2"><Link className="underline" to={`/admin/users/${r.subject.id}`}>{r.subject.email}</Link></td>
            <td className="p-2 font-mono text-xs">{r.method ?? ''}</td>
            <td className="max-w-72 truncate p-2 font-mono text-xs" title={r.path ?? undefined}>{r.path ?? ''}</td>
            <td className="p-2">{r.status ?? ''}</td>
            <td className="p-2">{r.detail ?? ''}</td>
          </tr>
        ))}
      </Table>
      {audit.data && <Pager data={audit.data} onPage={f.setPage} />}
    </section>
  );
}
