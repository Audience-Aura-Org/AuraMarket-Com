"use client";

import { useEffect, useRef, useState } from 'react';
import { FileText, Loader2, MapPin, Mic, Pause, Play, User } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { formatDuration, formatSize } from './chatFeatures';

// Starting one voice message stops the one that was playing.
let playing = null;
const SPEEDS = [1, 1.5, 2];

function VoiceNote({ attachment, uploading, own, avatar }) {
  const audioRef = useRef(null);
  const [active, setActive] = useState(false);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const total = Number(attachment.duration) || 0;

  useEffect(() => {
    const el = audioRef.current;
    return () => { if (playing === el) playing = null; el?.pause(); };
  }, []);

  const toggle = async () => {
    const el = audioRef.current;
    if (!el) return;
    if (!el.paused) { el.pause(); return; }
    if (playing && playing !== el) playing.pause();
    playing = el;
    el.playbackRate = speed;
    try { await el.play(); } catch (err) {
      if (err?.name !== 'AbortError') toast.error('This voice message cannot be played here.');
    }
  };

  const changeSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  return (
    <div className="voice-note flex w-[280px] max-w-full items-center gap-1">
      <div className={`relative flex size-10 shrink-0 items-center justify-center rounded-full bg-[#593d30] text-[#ebc5af] ${own ? '' : 'order-last'}`}>
        {typeof avatar === 'string' && avatar
          ? <img src={avatar} alt="" className="size-full rounded-full object-cover" />
          : <User className="size-5" />}
        <Mic className={`absolute -bottom-0.5 size-4 rounded-full bg-[var(--wa-in)] text-emerald-400 ${own ? '-right-1' : '-left-1'}`} />
      </div>
      <audio
        ref={audioRef}
        src={attachment.url}
        preload="none"
        onPlay={() => setActive(true)}
        onPause={() => setActive(false)}
        onEnded={() => { setActive(false); setTime(0); }}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
      />
      <button type="button" onClick={toggle} disabled={uploading} aria-label={active ? 'Pause voice message' : 'Play voice message'} className="flex size-10 shrink-0 items-center justify-center rounded-full text-[var(--wa-meta)] disabled:opacity-60">
        {uploading ? <Loader2 className="size-4 animate-spin" /> : active ? <Pause className="size-4" /> : <Play className="size-5 fill-current" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="relative flex h-7 items-center">
          <div aria-hidden="true" className="flex w-full items-center gap-[2px]">
            {Array.from({ length: 36 }, (_, i) => (
              <span key={i} className="flex-1 rounded-full bg-current" style={{
                height: 3 + Math.abs(Math.sin(i * 4.1) * Math.cos(i * 0.35)) * 16,
                opacity: i / 36 < time / Math.max(total, 1) ? 1 : 0.38,
              }} />
            ))}
          </div>
          <input
          type="range"
          min={0}
          max={Math.max(total, 1)}
          step={0.1}
          value={Math.min(time, Math.max(total, 1))}
          disabled={uploading}
          aria-label="Voice message position"
          onChange={(e) => {
            const next = Number(e.target.value);
            setTime(next);
            if (audioRef.current) audioRef.current.currentTime = next;
          }}
          className="voice-seek absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent"
        />
        </div>
        <span className="block text-fs-11 tabular-nums text-[var(--wa-meta)]"> {formatDuration(active || time ? time : total)}</span>
      </div>
      {active && (
        <button type="button" onClick={changeSpeed} aria-label="Playback speed" className="shrink-0 rounded-full bg-black/10 px-2 py-1 text-fs-11 font-semibold dark:bg-white/10">{speed}×</button>
      )}
    </div>
  );
}

export default function AttachmentBubble({ attachment, uploading = false, own, avatar }) {
  if (!attachment) return null;
  if (attachment.kind === 'audio') return <VoiceNote avatar={avatar} own={own} attachment={attachment} uploading={uploading} />;

  if (attachment.kind === 'location') {
    return (
      <a href={`https://www.google.com/maps?q=${attachment.lat},${attachment.lng}`} target="_blank" rel="noopener noreferrer" className="mb-1 flex w-[220px] max-w-full items-center gap-2.5 rounded-md bg-[var(--wa-preview)] p-2.5 active:opacity-80">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-red-500 text-white"><MapPin className="size-5" /></span>
        <span className="min-w-0">
          <span className="block truncate text-fs-13 font-semibold">{attachment.label || 'Location'}</span>
          <span className="block text-fs-12 font-medium text-[var(--wa-accent)]">Open in Maps</span>
        </span>
      </a>
    );
  }

  const ext = String(attachment.name || '').split('.').pop().slice(0, 5).toUpperCase();
  const details = [ext, formatSize(attachment.size)].filter(Boolean).join(' · ');
  const inner = (
    <>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-[var(--wa-fill)] text-[var(--wa-on-fill)]">
        {uploading ? <Loader2 className="size-5 animate-spin" /> : <FileText className="size-5" />}
      </span>
      <span className="min-w-0">
        <span className="line-clamp-2 block text-fs-13 font-semibold">{attachment.name || 'Document'}</span>
        <span className="block text-fs-11 text-[var(--wa-meta)]">{details}</span>
      </span>
    </>
  );
  const box = 'mb-1 flex w-[220px] max-w-full items-center gap-2.5 rounded-md bg-[var(--wa-preview)] p-2.5';
  return uploading
    ? <div className={box}>{inner}</div>
    : <a href={attachment.url} target="_blank" rel="noopener noreferrer" className={`${box} active:opacity-80`}>{inner}</a>;
}
