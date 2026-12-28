'use client';
/**
 * Settings → Finance: who may withdraw platform money to Mobile Money.
 * Admins can do everything else with money; only these approvers withdraw.
 * First setup: any admin. After that: only an approver can change the list.
 */
import { useEffect, useState } from 'react';
import { Check, Landmark, Loader2, RefreshCw } from 'lucide-react';
import api from '@/services/api';
import { toast } from 'react-hot-toast';
import { useFinanceSettings } from '@/lib/financeMode';

export default function FinanceSettings() {
  const finance = useFinanceSettings();
  const [selected, setSelected] = useState([]);
  const [saving, setSaving] = useState(false);
  const [check, setCheck] = useState(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    api.get('/admin/finance/check', { skipClientCache: true }).then((r) => setCheck(r?.data?.data?.check || null)).catch(() => {});
  }, []);
  const runCheck = async () => {
    setChecking(true);
    try {
      const r = await api.post('/admin/finance/check');
      setCheck(r?.data?.data?.check || null);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not run the balance check');
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => { setSelected(finance.approvers.map((a) => String(a._id))); }, [finance.approvers]);

  const original = finance.approvers.map((a) => String(a._id)).sort().join(',');
  const changed = [...selected].sort().join(',') !== original;
  const toggle = (id) => setSelected((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));

  const save = async () => {
    setSaving(true);
    try {
      await finance.saveApprovers(selected);
      toast.success('Finance approvers saved');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not save finance approvers');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section id="finance" className="scroll-mt-24 space-y-3 rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-5">
      <div>
        <h2 className="flex items-center gap-2 text-fs-12 font-bold uppercase tracking-widest text-emerald-500">
          <Landmark className="size-3.5" /> Finance
        </h2>
        <p className="mt-1 text-fs-11 text-[var(--text-secondary)]">
          Admins can manage balances and transactions. Only the finance approvers chosen here can withdraw platform money to Mobile Money (Treasury → New payout).
        </p>
      </div>

      <BalanceCheck check={check} checking={checking} onRun={runCheck} />

      {finance.loading ? (
        <div className="flex justify-center py-6"><Loader2 className="size-5 animate-spin text-[var(--text-secondary)]" /></div>
      ) : (
        <>
          <p className="rounded-xl bg-[var(--bg-secondary)] px-3 py-2.5 text-fs-11 text-[var(--text-secondary)]">
            {finance.approvers.length === 0
              ? 'No approvers yet, so nobody can withdraw. Any admin can choose the first approvers.'
              : finance.canEdit
                ? 'You are a finance approver: you can withdraw and change this list.'
                : 'Only a finance approver can change this list.'}
          </p>

          <ul className="divide-y divide-[var(--glass-border)] rounded-xl border border-[var(--glass-border)]" aria-label="Admin accounts">
            {finance.admins.map((a) => {
              const id = String(a._id);
              const on = selected.includes(id);
              return (
                <li key={id}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    disabled={!finance.canEdit}
                    onClick={() => toggle(id)}
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-left disabled:cursor-default"
                  >
                    <span className={`flex size-5 shrink-0 items-center justify-center rounded-md border ${on ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--glass-border)]'}`}>
                      {on && <Check className="size-3.5" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-fs-12 font-semibold text-[var(--text-primary)]">{a.name || a.email}</span>
                      <span className="block truncate text-fs-10 text-[var(--text-secondary)]">{[a.username && `@${a.username}`, a.email].filter(Boolean).join(' · ')}</span>
                    </span>
                    {on && <span className="shrink-0 rounded-full bg-emerald-500/10 px-2 py-0.5 text-fs-9 font-semibold text-emerald-600">Approver</span>}
                  </button>
                </li>
              );
            })}
            {finance.admins.length === 0 && <li className="px-3 py-4 text-center text-fs-11 text-[var(--text-secondary)]">No admin accounts found.</li>}
          </ul>

          {finance.canEdit && (
            <div className="flex items-center justify-end gap-3">
              {selected.length === 0 && changed && <span className="text-fs-10 text-amber-600">With no approvers, nobody can withdraw.</span>}
              <button
                type="button"
                onClick={save}
                disabled={!changed || saving}
                className="flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2 text-fs-12 font-bold text-white disabled:opacity-40"
              >
                {saving && <Loader2 className="size-3.5 animate-spin" />}
                Save approvers
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

const xaf = (n) => `${Math.round(Number(n || 0)).toLocaleString('fr-CM')} XAF`;
const STATUS = {
  ok: { label: 'Balanced', cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' },
  shortfall: { label: 'Money short', cls: 'bg-red-500/10 text-red-600 dark:text-red-400' },
  incomplete: { label: 'Check by hand', cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-400' },
};

/** Daily check: money at the providers vs what Auradime owes. */
function BalanceCheck({ check, checking, onRun }) {
  const st = STATUS[check?.status];
  return (
    <div className="space-y-2 rounded-xl border border-[var(--glass-border)] p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-fs-12 font-semibold text-[var(--text-primary)]">Daily balance check</p>
        <button type="button" onClick={onRun} disabled={checking} className="flex items-center gap-1.5 rounded-lg border border-[var(--glass-border)] px-2.5 py-1 text-fs-11 font-semibold disabled:opacity-50">
          {checking ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Check now
        </button>
      </div>
      {!check ? (
        <p className="text-fs-11 text-[var(--text-secondary)]">No check yet. It runs every day; press Check now to run it.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-fs-11">
            {st && <span className={`rounded-full px-2 py-0.5 font-semibold ${st.cls}`}>{st.label}</span>}
            <span className="text-[var(--text-secondary)]">{new Date(check.ran_at).toLocaleString()}</span>
          </div>
          <dl className="space-y-1 text-fs-11 tabular-nums">
            {(check.providers || []).map((p) => (
              <div key={p.name} className="flex justify-between gap-2"><dt className="text-[var(--text-secondary)]">{p.name}</dt><dd>{p.read ? xaf(p.balance) : <span className="text-amber-600">{p.note || 'not read'}</span>}</dd></div>
            ))}
            <div className="flex justify-between gap-2 border-t border-[var(--glass-border)] pt-1 font-semibold"><dt>Money at providers</dt><dd>{xaf(check.provider_total)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--text-secondary)]">Owed: wallets</dt><dd>{xaf(check.owed?.wallets)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--text-secondary)]">Owed: escrow held</dt><dd>{xaf(check.owed?.escrow)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-[var(--text-secondary)]">Owed: withdrawals not yet sent</dt><dd>{xaf(check.owed?.withdrawals)}</dd></div>
            <div className="flex justify-between gap-2 font-semibold"><dt>Total owed</dt><dd>{xaf(check.owed?.total)}</dd></div>
            <div className={`flex justify-between gap-2 font-semibold ${check.difference < 0 ? 'text-red-600' : 'text-emerald-600'}`}><dt>{check.difference < 0 ? 'Short by' : 'Spare'}</dt><dd>{xaf(Math.abs(check.difference))}</dd></div>
            {Number(check.manual_net) !== 0 && <div className="flex justify-between gap-2 text-[var(--text-secondary)]"><dt>Credited by hand (all time)</dt><dd>{xaf(check.manual_net)}</dd></div>}
          </dl>
          {check.status === 'incomplete' && <p className="text-fs-10 text-[var(--text-secondary)]">Some balances could not be read automatically: add them from the provider dashboard. The real gap is smaller than shown.</p>}
        </>
      )}
    </div>
  );
}
