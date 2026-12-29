'use client';

/**
 * The rider's "Confirm delivery" form. P2P deliveries need a photo at the door as proof
 * (a note alone is refused by the server); collecting less cash than due needs a reason.
 */
import { useState } from 'react';
import { Camera, Check, Loader2 } from 'lucide-react';
import { uploadService } from '@/services/upload';

const FIELD = 'min-h-11 w-full rounded-xl border border-[var(--glass-border)] bg-[var(--bg-primary)] px-3 text-fs-13 outline-none';

export default function RiderDropoffForm({ shipment: s, busy = false, onConfirm }) {
  const [note, setNote] = useState('');
  const [cash, setCash] = useState('');
  const [cashNote, setCashNote] = useState('');
  const [photo, setPhoto] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

  const needsPhoto = s.type === 'p2p';
  const due = Number(s.cash_to_collect) || 0;
  const short = due > 0 && cash !== '' && Number(cash) < due;
  const ready = note.trim() && (!needsPhoto || photo) && (due === 0 || cash !== '') && (!short || cashNote.trim()) && !uploading;

  const takePhoto = async (file) => {
    if (!file) return;
    setError(''); setUploading(true);
    try {
      const res = await uploadService.uploadSingle(file, 'general');
      if (!res?.data?.url) throw new Error();
      setPhoto(res.data.url);
    } catch { setError('Photo upload failed. Try again.'); }
    setUploading(false);
  };

  const submit = () => onConfirm({
    status: 'delivered', note: note.trim(), receiver_name: note.trim(),
    ...(photo ? { proof_image: photo } : {}),
    ...(due > 0 ? { cash_collected: Number(cash) } : {}),
    ...(short ? { cash_note: cashNote.trim() } : {}),
  });

  return (
    <>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Who received it? e.g. Handed to Jean" aria-label="Delivery note" className={FIELD} />
      {due > 0 && <input inputMode="numeric" value={cash} onChange={(e) => setCash(e.target.value.replace(/\D/g, ''))} placeholder={`Cash collected (XAF), due ${due.toLocaleString()}`} aria-label="Cash collected" className={`${FIELD} tabular-nums`} />}
      {short && <input value={cashNote} onChange={(e) => setCashNote(e.target.value)} placeholder="Why less cash? It is recorded for your agency" aria-label="Why less cash?" className={FIELD} />}
      {needsPhoto && (
        <label className={`${FIELD} flex cursor-pointer items-center gap-2 text-[var(--text-secondary)]`}>
          {uploading ? <Loader2 className="size-4 animate-spin" /> : <Camera className="size-4" />}
          <span className="flex-1">{photo ? 'Photo added · tap to retake' : 'Photo at the door (required)'}</span>
          <input type="file" accept="image/*" capture="environment" aria-label="Photo at the door" className="sr-only" onChange={(e) => takePhoto(e.target.files?.[0])} />
        </label>
      )}
      {error && <p className="text-fs-11 text-rose-600">{error}</p>}
      <button type="button" disabled={busy || !ready} onClick={submit} className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 text-fs-12 font-semibold text-white disabled:opacity-50">
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Confirm delivery
      </button>
    </>
  );
}
