import { useState } from 'react';
import { Link } from 'react-router';
import LengthPicker from '../../LengthPicker';
import Select from '../../Select';
import {
  AdminBilling, creditsForJob, EXTRAS, Extra, LANGUAGES, modelOptions, styleOptions, uploadFailed, useAdminDocs, useAdminStartJob, useAdminUploadForUser,
  useAdminUserDoc, useAdminUserMethods, useModels,
} from '../../api';
import { t } from '../../i18n';
import { inputCls } from './ui';

// Admin starts a summary on the user's behalf: the job is owned by the user (their list, their emails on failure).
export function StartForUser({ userId, email }: { userId: string; email: string }) {
  const docs = useAdminDocs({ q: '', status: 'analyzed', userId, page: 1 });
  const methods = useAdminUserMethods(userId);
  const models = useModels().data;
  const upload = useAdminUploadForUser(userId);
  const start = useAdminStartJob(userId);
  const [docId, setDocId] = useState('');
  const [language, setLanguage] = useState('auto');
  const [lengthPercent, setLengthPercent] = useState(33);
  const [method, setMethod] = useState('studio');
  const [model, setModel] = useState('');
  const [extras, setExtras] = useState<Extra[]>([]);
  const [billing, setBilling] = useState<AdminBilling>('free');
  const doc = useAdminUserDoc(userId, docId || undefined);

  const options = styleOptions((methods.data ?? []).map((m) => ({ ...m, instructions: '', createdAt: '', updatedAt: '' })));
  const modelId = models?.find((m) => m.id === model) ?? models?.[0];
  const d = doc.data;
  const ready = d?.status === 'analyzed' && !!d.words;
  const cost = ready ? creditsForJob(d.words!, modelId?.multiplier) : 0;
  // A deleted source file would 409 at start.
  const pickable = (docs.data?.items ?? []).filter((p) => !p.fileDeletedAt);

  function choose(file: File | undefined) {
    if (file) upload.mutate(file, { onSuccess: (created) => setDocId(created.id) });
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    const label = billing === 'free' ? t('admin.users.start.free') : t('admin.users.start.charge', { n: cost });
    if (!window.confirm(t('admin.users.start.confirm', { email, billing: label }))) return;
    start.mutate({
      documentId: docId, language, lengthPercent, method, billing,
      ...(extras.length ? { extras } : {}),
      ...(modelId ? { model: modelId.id } : {}),
    });
  }
  const toggle = (v: Extra) => setExtras(extras.includes(v) ? extras.filter((x) => x !== v) : [...extras, v]);
  const err = upload.error ?? start.error ?? doc.error;

  return (
    <form onSubmit={submit} data-testid="admin-start-job" className="space-y-3 rounded border bg-white p-4">
      <h2 className="font-medium">{t('admin.users.start.title')}</h2>
      <p className="text-sm text-gray-600">{t('admin.users.start.intro')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">{t('admin.users.start.pick')}
          <select data-testid="admin-start-doc" value={docId} onChange={(e) => setDocId(e.target.value)} className={inputCls}>
            <option value="">{pickable.length ? t('admin.users.start.pickPlaceholder') : t('admin.users.start.noDocs')}</option>
            {d && !pickable.some((p) => p.id === d.id) && <option value={d.id}>{d.filename}</option>}
            {pickable.map((p) => <option key={p.id} value={p.id}>{p.filename}</option>)}
          </select>
        </label>
        <label className="block text-sm">{t('admin.users.start.or')}
          <input data-testid="admin-start-upload" type="file" accept="application/pdf,.pdf" disabled={upload.isPending}
            onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} className={inputCls} />
        </label>
      </div>
      {upload.isPending && <p className="text-sm">{t('admin.users.start.uploading')}</p>}
      {d?.status === 'uploaded' && !uploadFailed(d) && <p className="text-sm">{t('admin.users.start.analyzing', { name: d.filename })}</p>}
      {d && (d.status === 'rejected' || uploadFailed(d)) && <p className="text-sm text-red-600">{d.status === 'rejected' ? d.rejectReason : t('api.uploadFailed')}</p>}

      {ready && (<>
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label={t('common.language')} value={language} onChange={setLanguage} options={LANGUAGES} />
          <Select label={t('common.style')} value={method} onChange={setMethod} options={options} />
          {models && models.length > 1 && modelId && <Select label={t('common.model')} value={modelId.id} onChange={setModel} options={modelOptions(models)} />}
        </div>
        <LengthPicker value={lengthPercent} onChange={setLengthPercent} words={d.words ?? undefined} />
        <div className="text-sm">
          {t('admin.users.start.extras')}{' '}
          {EXTRAS.map(([v, label]) => <label key={v} className="mr-3"><input type="checkbox" checked={extras.includes(v)} onChange={() => toggle(v)} /> {label}</label>)}
        </div>
        <fieldset className="space-y-1 text-sm">
          <legend className="font-medium">{t('admin.users.start.billing')}</legend>
          <label className="block"><input type="radio" name="billing" data-testid="admin-start-free" checked={billing === 'free'} onChange={() => setBilling('free')} /> {t('admin.users.start.free')} <span className="text-gray-500">· {t('admin.users.start.freeHint')}</span></label>
          <label className="block"><input type="radio" name="billing" checked={billing === 'charge'} onChange={() => setBilling('charge')} /> {t('admin.users.start.charge', { n: cost })}</label>
        </fieldset>
        <button disabled={start.isPending} data-testid="admin-start-go" className="rounded bg-black px-4 py-2 text-white disabled:opacity-50">{t('admin.users.start.go')}</button>
      </>)}
      {err && <p className="text-red-600">{err.message}</p>}
      {start.isSuccess && (
        <p className="text-sm text-green-700">{t('admin.users.start.started')} <Link data-testid="admin-start-job-link" className="underline" to={`/admin/jobs/${start.data.id}`}>{t('admin.users.start.openJob')}</Link></p>
      )}
    </form>
  );
}
