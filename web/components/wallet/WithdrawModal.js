"use client";
/**
 * components/wallet/WithdrawModal.js
 * Auradime — Universal Withdrawal Request Modal
 *
 * Used by both /wallet (users) and /vendor/wallet (vendors).
 * Submits to POST /api/withdrawals (new WithdrawalRequest system).
 * Balance is reserved while admin approves and sends the payout.
 */

import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X, CheckCircle2, Phone,
  ArrowRight, ArrowLeft, Wallet, AlertCircle, Loader2
} from 'lucide-react';
import api from '@/services/api';
import { paymentMessage } from '@/lib/paymentLabels';
import { resolveConfiguredCameroonMobileMoneyGateway } from '@/services/paymentProvider';
import { FIELD } from '@/lib/formStyles';
import NetworkLogo from '@/components/wallet/NetworkLogo';
import { useAuthStore } from '@/hooks/useAuth';

const fmt = (n) => Number(n || 0).toLocaleString('fr-CM');

// Wrong-number guard rails (mirror backend utils/payoutNumber).
const localCm = (v) => String(v || '').replace(/\D/g, '').replace(/^00237|^237/, '').replace(/^0+/, '');
const validCm = (v) => /^6\d{8}$/.test(localCm(v));
const networkName = (v) => {
  const n = localCm(v);
  if (!/^6\d{8}$/.test(n)) return '';
  const p3 = Number(n.slice(0, 3));
  return (p3 >= 655 && p3 <= 659) || ['69', '62'].includes(n.slice(0, 2)) ? 'Orange Money' : 'MTN Mobile Money';
};
const spaced = (v) => { const n = localCm(v); return n.length === 9 ? `${n[0]} ${n.slice(1, 3)} ${n.slice(3, 5)} ${n.slice(5, 7)} ${n.slice(7)}` : String(v || ''); };

const METHODS = [
  { id: 'momo',     label: 'Mobile Money',   sub: 'MTN or Orange Money: approve the prompt on your phone',  icon: Phone,  color: 'bg-yellow-500/10 text-yellow-500 border-yellow-500/20' },
];

const COUNTRIES = [
  { code: 'CM', label: 'Cameroon' }, { code: 'NG', label: 'Nigeria' }, { code: 'KE', label: 'Kenya' },
  { code: 'GH', label: 'Ghana' },   { code: 'UG', label: 'Uganda' },  { code: 'RW', label: 'Rwanda' },
  { code: 'TZ', label: 'Tanzania' },{ code: 'ZA', label: 'South Africa' },
];

export default function WithdrawModal({ balance, onClose, onSuccess }) {
  const setWalletBalance = useAuthStore((state) => state.setWalletBalance);
  const accountPhone = useAuthStore((state) => state.user?.phone);
  const [confirmPhone, setConfirmPhone] = useState('');
  const [step, setStep]     = useState(1); // 1=amount, 2=method, 3=details, 4=review
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState(null);

  // Load initial form values from localStorage if they exist
  const [form, setForm]     = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('aura_withdrawal_form');
        if (saved) {
          const parsed = JSON.parse(saved);
          return {
            firstName: parsed.firstName || '',
            lastName: parsed.lastName || '',
            country: parsed.country || 'CM',
            phoneNumber: parsed.phoneNumber || '',
            eversendTag: parsed.eversendTag || '',
            note: ''
          };
        }
      } catch (e) {
        console.error('Failed to parse saved withdrawal form:', e);
      }
    }
    return { firstName: '', lastName: '', country: 'CM', phoneNumber: '', eversendTag: '', note: '' };
  });

  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState('');
  const [done, setDone]       = useState(false);

  const amtNum = Number(amount) || 0;
  const MIN = 500;
  const availableBalance = Number(balance || 0);

  const continueFromAmount = () => {
    setError('');
    if (!Number.isFinite(amtNum) || amtNum < MIN) {
      setError(`Minimum withdrawal amount is ${fmt(MIN)} XAF.`);
      return;
    }
    if (amtNum > availableBalance) {
      setError(`You only have ${fmt(availableBalance)} XAF available.`);
      return;
    }
    setStep(2);
  };

  const field = (key, label, placeholder, type = 'text') => (
    <div className="space-y-1.5 font-poppins font-normal">
      <label className="text-fs-10 lg:text-fs-12 font-semibold tracking-widest text-[var(--text-secondary)] opacity-50">{label}</label>
      <div className="relative">
        <input type={type} placeholder={placeholder} value={form[key]}
          onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
          className={type === 'tel' ? `${FIELD} pr-14` : FIELD} />
        {type === 'tel' && <NetworkLogo phone={form[key]} />}
      </div>
    </div>
  );

  const submit = async () => {
    setLoading(true); setError('');
    try {
      const route = await resolveConfiguredCameroonMobileMoneyGateway(form.phoneNumber);
      const res = await api.post('/withdrawals', {
        payout_gateway: route.gateway,
        amount: amtNum,
        currency: 'XAF',
        withdrawal_method: method.id,
        recipient_details: {
          first_name: form.firstName,
          last_name:  form.lastName,
          country:    form.country,
          phone_number:   method.id === 'momo'     ? form.phoneNumber  || null : null,
          confirm_phone_number: method.id === 'momo' ? confirmPhone || null : null,
          eversend_tag:   method.id === 'eversend' ? form.eversendTag  || null : null,
          beneficiary_id: null,
        },
        note: form.note || null,
      });

      // Save form details in localStorage for next time (excluding note)
      if (typeof window !== 'undefined') {
        const toSave = {
          firstName: form.firstName,
          lastName: form.lastName,
          country: form.country,
          phoneNumber: form.phoneNumber,
          eversendTag: form.eversendTag,
        };
        localStorage.setItem('aura_withdrawal_form', JSON.stringify(toSave));
      }

      // The server returns the committed post-debit balance: apply it now so
      // the top nav and every wallet view update instantly. Older servers
      // without it fall back to a refetch.
      const committed = Number(res.data?.data?.balance);
      if (Number.isFinite(committed)) setWalletBalance(committed);
      else window.dispatchEvent(new CustomEvent('aura:wallet-updated'));
      setDone(true);
      if (onSuccess) onSuccess(res.data);
    } catch (e) {
      setError(e?.response?.data?.message || 'Submission failed. Please try again.');
    } finally { setLoading(false); }
  };

  const Steps = () => (
    <div className="flex items-center gap-2 mb-8">
      {[1, 2, 3, 4].map(i => (
        <div key={i} className="flex items-center gap-2">
          <div className={`size-6 rounded-full flex items-center justify-center text-fs-10 lg:text-fs-12 font-semibold transition-all ${i < step ? 'bg-emerald-500 text-white' : i === step ? 'bg-[var(--accent)] text-white' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] opacity-30'}`}>
            {i < step ? <CheckCircle2 className="size-3" /> : i}
          </div>
          {i < 4 && <div className={`flex-1 h-px transition-all ${i < step ? 'bg-emerald-500' : 'bg-[var(--glass-border)]'}`} style={{ width: 24 }} />}
        </div>
      ))}
    </div>
  );

  if (done) {
    return (
      <div className="fixed inset-0 z-[500] flex items-center justify-center p-4 bg-black/80 backdrop-blur-xl">
        <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
          className="w-full max-w-sm bg-[var(--bg-primary)] border border-[var(--glass-border)] rounded-[2.5rem] p-10 text-center space-y-6 font-poppins">
          <div className="size-20 rounded-3xl bg-emerald-500/10 flex items-center justify-center mx-auto">
            <CheckCircle2 className="size-10 text-emerald-500" />
          </div>
          <div>
            <h2 className="text-xl font-semibold tracking-tight">Request Submitted</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-2 leading-relaxed font-normal">
              Your withdrawal of <strong className="tabular-nums">{fmt(amtNum)} XAF</strong> is pending admin approval. You'll be notified when it's processed.
            </p>
          </div>
          <button onClick={onClose}
            className="w-full h-13 bg-[var(--text-primary)] text-[var(--bg-primary)] rounded-2xl font-semibold text-sm py-3 hover:bg-[var(--accent)] hover:text-white transition-all">
            Done
          </button>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[500] flex items-center justify-center p-4 bg-black/80 backdrop-blur-xl">
      <div className="absolute inset-0" onClick={onClose} />
      <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
        className="relative w-full max-w-md bg-[var(--bg-primary)] border border-[var(--glass-border)] rounded-[2.5rem] p-8 shadow-2xl max-h-[92vh] overflow-y-auto font-poppins font-normal">

        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            {step > 1 && (
              <button onClick={() => setStep(s => s - 1)} className="size-8 rounded-full bg-[var(--bg-secondary)] flex items-center justify-center">
                <ArrowLeft className="size-4 text-[var(--text-secondary)]" />
              </button>
            )}
            <div>
              <h2 className="text-base font-semibold tracking-tight">Withdraw Funds</h2>
              <p className="text-fs-10 lg:text-fs-12 text-[var(--text-secondary)] opacity-40 tabular-nums">Available: {fmt(balance)} XAF</p>
            </div>
          </div>
          <button onClick={onClose} className="size-8 rounded-full bg-[var(--bg-secondary)] flex items-center justify-center">
            <X className="size-4 text-[var(--text-secondary)]" />
          </button>
        </div>

        <Steps />

        {/* STEP 1: Amount */}
        {step === 1 && (
          <div className="space-y-6">
            <div>
              <label className="text-fs-10 lg:text-fs-12 font-semibold tracking-widest text-[var(--text-secondary)] opacity-50 block mb-3">AMOUNT (XAF)</label>
              <input type="number" min={MIN} max={availableBalance}
                value={amount} onChange={e => setAmount(e.target.value)}
                placeholder="0"
                className="w-full bg-[var(--bg-secondary)] border border-[var(--glass-border)] rounded-2xl py-5 text-2xl font-medium text-center outline-none focus:border-[var(--accent)] tabular-nums" />
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[500, 5000, 10000].map(q => (
                <button key={q} onClick={() => setAmount(String(Math.min(q, availableBalance)))}
                  className="p-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--glass-border)] text-xs font-semibold hover:border-[var(--accent)] transition-all">
                  {fmt(q)}
                </button>
              ))}
            </div>
            {amtNum > 0 && amtNum < MIN && (
              <p className="text-xs text-amber-500 font-semibold flex items-center gap-2">
                <AlertCircle className="size-3.5" /> Minimum is {fmt(MIN)} XAF
              </p>
            )}
            {amtNum > availableBalance && (
              <p className="text-xs text-red-500 font-semibold flex items-center gap-2">
                <AlertCircle className="size-3.5" /> Exceeds your balance of {fmt(availableBalance)} XAF
              </p>
            )}
            {error && <p className="text-xs text-red-500 font-semibold flex items-center gap-2"><AlertCircle className="size-3.5" />{paymentMessage(error)}</p>}
            <button onClick={continueFromAmount} disabled={amtNum < MIN || amtNum > availableBalance}
              className="w-full h-13 bg-[var(--accent)] text-white rounded-2xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-30 transition-all py-3">
              Continue <ArrowRight className="size-4" />
            </button>
          </div>
        )}

        {/* STEP 2: Method */}
        {step === 2 && (
          <div className="space-y-4">
            <p className="text-fs-10 lg:text-fs-12 font-semibold tracking-widest text-[var(--text-secondary)] opacity-50">SELECT METHOD</p>
            {METHODS.map(m => {
              const MIcon = m.icon;
              return (
                <button key={m.id} onClick={() => { setMethod(m); setStep(3); }}
                  className={`w-full p-5 rounded-2xl border flex items-center gap-4 hover:border-[var(--accent)] transition-all text-left ${method?.id === m.id ? 'border-[var(--accent)] bg-[var(--accent)]/5' : 'border-[var(--glass-border)] bg-[var(--bg-secondary)]'}`}>
                  <div className={`size-11 rounded-xl flex items-center justify-center border ${m.color}`}>
                    <MIcon className="size-5" />
                  </div>
                  <div>
                    <p className="font-semibold text-sm">{m.label}</p>
                    <p className="text-fs-10 lg:text-fs-12 text-[var(--text-secondary)] opacity-50">{m.sub}</p>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* STEP 3: Recipient Details */}
        {step === 3 && method && (
          <div className="space-y-4">
            <p className="text-fs-10 lg:text-fs-12 font-semibold tracking-widest text-[var(--text-secondary)] opacity-50">RECIPIENT DETAILS</p>

            <div className="grid grid-cols-2 gap-3">
              {field('firstName', 'FIRST NAME', 'John')}
              {field('lastName',  'LAST NAME',  'Doe')}
            </div>
            <div className="space-y-1.5">
              <label className="text-fs-10 lg:text-fs-12 font-semibold tracking-widest text-[var(--text-secondary)] opacity-50">COUNTRY</label>
              <select value={form.country} onChange={e => setForm(f => ({ ...f, country: e.target.value }))}
                className="w-full h-12 px-4 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--glass-border)] text-sm font-semibold outline-none focus:border-[var(--accent)] transition-all">
                {COUNTRIES.map(c => <option key={c.code} value={c.code}>{c.label}</option>)}
              </select>
            </div>
            {method.id === 'momo'     && field('phoneNumber',  'MOBILE WALLET NUMBER', '+237...', 'tel')}
            {method.id === 'momo' && (
              <div className="space-y-1.5 font-poppins font-normal">
                <label htmlFor="wd-confirm" className="text-fs-10 lg:text-fs-12 font-semibold tracking-widest text-[var(--text-secondary)] opacity-50">TYPE THE NUMBER AGAIN</label>
                <input id="wd-confirm" type="tel" inputMode="tel" autoComplete="off" placeholder="Same number, to be sure" value={confirmPhone}
                  onChange={(e) => setConfirmPhone(e.target.value)} onPaste={(e) => e.preventDefault()} className={FIELD} />
                {confirmPhone && localCm(confirmPhone) !== localCm(form.phoneNumber) && <p className="text-fs-11 font-semibold text-red-500">The two numbers do not match.</p>}
              </div>
            )}
            {method.id === 'momo' && validCm(form.phoneNumber) && accountPhone && localCm(accountPhone) !== localCm(form.phoneNumber) && (
              <p className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-fs-11 font-medium text-amber-700 dark:text-amber-400">
                This is not your account's phone number. If it is a new number, an admin checks it before the money is sent.
              </p>
            )}

            {field('note', 'NOTE (OPTIONAL)', 'Reason for withdrawal...')}
            <button onClick={() => {
              const missing =
                !form.firstName || !form.lastName ||
                (method.id === 'momo'     && !form.phoneNumber) ||
                (method.id === 'eversend' && !form.eversendTag);
              if (missing) { setError('Please fill all required fields.'); return; }
              if (method.id === 'momo' && form.country === 'CM' && !validCm(form.phoneNumber)) { setError('This is not a valid MTN or Orange Money number in Cameroon.'); return; }
              if (method.id === 'momo' && localCm(confirmPhone) !== localCm(form.phoneNumber)) { setError('Type the same number twice to confirm it.'); return; }
              setError(''); setStep(4);
            }}
              className="w-full h-13 bg-[var(--accent)] text-white rounded-2xl font-semibold text-sm flex items-center justify-center gap-2 transition-all py-3">
              Review <ArrowRight className="size-4" />
            </button>
            {error && <p className="text-xs text-red-500 font-semibold text-center">{paymentMessage(error)}</p>}
          </div>
        )}

        {/* STEP 4: Review & Submit */}
        {step === 4 && method && (
          <div className="space-y-5">
            <p className="text-fs-10 lg:text-fs-12 font-semibold tracking-widest text-[var(--text-secondary)] opacity-50">REVIEW & CONFIRM</p>
            <div className="bg-[var(--bg-secondary)] border border-[var(--glass-border)] rounded-2xl p-5 space-y-3">
              {[
                ['Amount',     `${fmt(amtNum)} XAF`],
                ['Method',     method.label],
                ['Recipient',  `${form.firstName} ${form.lastName}`],
                ['Country',    COUNTRIES.find(c => c.code === form.country)?.label || form.country],
                ['Destination', method.id === 'momo' ? `${spaced(form.phoneNumber)}${networkName(form.phoneNumber) ? ` · ${networkName(form.phoneNumber)}` : ''}` : (form.eversendTag || '—')],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between text-xs">
                  <span className="text-[var(--text-secondary)] opacity-50 font-semibold">{k}</span>
                  <span className="font-semibold">{v}</span>
                </div>
              ))}
            </div>
            {method.id === 'momo' && (
              <div className="rounded-2xl border-2 border-[var(--text-primary)]/15 p-4 text-center">
                <p className="text-fs-11 font-semibold text-[var(--text-secondary)]">Money goes to</p>
                <p className="mt-1 text-2xl font-bold tracking-wide tabular-nums">{spaced(form.phoneNumber)}</p>
                <p className="text-fs-12 font-medium text-[var(--text-secondary)]">{networkName(form.phoneNumber)} · {form.firstName} {form.lastName}</p>
              </div>
            )}
            <div className="p-4 rounded-2xl bg-amber-500/5 border border-amber-500/20 text-xs text-amber-600 font-semibold leading-relaxed">
              Check the number: money sent to a wrong number cannot be recovered. A new number is checked by an admin before the money is sent.
            </div>
            {error && <p className="text-xs text-red-500 font-semibold flex items-center gap-2"><AlertCircle className="size-3.5" />{paymentMessage(error)}</p>}
            <button onClick={submit} disabled={loading}
              className="w-full h-13 bg-[var(--text-primary)] text-[var(--bg-primary)] rounded-2xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50 hover:bg-[var(--accent)] hover:text-white transition-all py-3">
              {loading ? <Loader2 className="size-4 animate-spin" /> : <Wallet className="size-4" />}
              {!loading && 'Submit Withdrawal Request'}
            </button>
          </div>
        )}
      </motion.div>
    </div>
  );
}
