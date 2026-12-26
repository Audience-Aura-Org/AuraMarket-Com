"use client";

import { useEffect, useRef, useState } from 'react';
import { Send, Trash2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { formatDuration, VOICE_MAX_SECONDS } from './chatFeatures';

// AAC in MP4 first: every phone can play it. iPhones cannot all play WebM.
const FORMATS = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
const EXTENSIONS = { 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/ogg': 'ogg' };

export const canRecordVoice = () =>
  typeof window !== 'undefined' && Boolean(window.MediaRecorder && navigator.mediaDevices?.getUserMedia);

/** Records as soon as it is shown. onDone(file, seconds) sends, onCancel throws it away. */
export default function VoiceRecorder({ onDone, onCancel }) {
  const recorderRef = useRef(null);
  const startedAtRef = useRef(0);
  const sendRef = useRef(false);
  const callbacks = useRef({ onDone, onCancel });
  callbacks.current = { onDone, onCancel };
  const [seconds, setSeconds] = useState(0);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let stream = null;
    let timer = null;
    const chunks = [];
    sendRef.current = false;

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        if (cancelled) return;
        toast.error(err?.name === 'NotFoundError' ? 'No microphone was found.' : 'Allow the microphone to send voice messages.');
        callbacks.current.onCancel();
        return;
      }
      if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
      const mimeType = FORMATS.find((type) => window.MediaRecorder.isTypeSupported?.(type));
      const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32000 });
      recorderRef.current = recorder;
      recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        clearInterval(timer);
        if (!sendRef.current) return;
        const duration = Math.round((Date.now() - startedAtRef.current) / 1000);
        const type = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(chunks, { type });
        if (!blob.size || duration < 1) { toast('Record for at least a second.'); callbacks.current.onCancel(); return; }
        callbacks.current.onDone(new File([blob], `voice-${Date.now()}.${EXTENSIONS[type] || 'webm'}`, { type }), duration);
      };
      recorder.start();
      startedAtRef.current = Date.now();
      setReady(true);
      timer = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setSeconds(elapsed);
        if (elapsed >= VOICE_MAX_SECONDS && recorder.state === 'recording') { sendRef.current = true; recorder.stop(); }
      }, 250);
    })();

    return () => {
      cancelled = true;
      clearInterval(timer);
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') { sendRef.current = false; recorder.stop(); }
      else stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const send = () => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    sendRef.current = true;
    recorder.stop();
  };

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2" role="group" aria-label="Recording a voice message">
      <button type="button" onClick={() => callbacks.current.onCancel()} aria-label="Delete recording" className="flex size-10 shrink-0 items-center justify-center rounded-full text-red-600 active:bg-[var(--bg-primary)]"><Trash2 className="size-5" /></button>
      <div className="flex min-h-[42px] min-w-0 flex-1 items-center gap-2.5 rounded-[22px] bg-[var(--bg-primary)] px-4 ring-1 ring-[var(--glass-border)]">
        <span className={`size-2.5 rounded-full bg-red-500 ${ready ? 'animate-pulse' : 'opacity-40'}`} />
        <span className="text-fs-14 font-semibold tabular-nums">{formatDuration(seconds)}</span>
        <span className="truncate text-fs-12 text-[var(--text-secondary)]">{ready ? 'Recording…' : 'Waiting for the microphone…'}</span>
      </div>
      <button type="button" onClick={send} disabled={!ready} aria-label="Send voice message" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white disabled:opacity-60"><Send className="size-[18px]" /></button>
    </div>
  );
}
