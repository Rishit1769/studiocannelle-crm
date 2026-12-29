"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { inputClass } from "@/components/work/ui";

type Recording = {
  id: string;
  recordedAt: string;
  durationSeconds: number | null;
  sizeBytes: number;
  recordedBy: { id: string; name: string } | null;
  url: string;
};

export function CallRecorder({ clientId, callLogId }: { clientId: string; callLogId: string }) {
  const [consent, setConsent] = useState(false);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [speakers, setSpeakers] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState("");
  const [speakerId, setSpeakerId] = useState("");
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [items, setItems] = useState<Recording[]>([]);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  async function refresh() {
    try {
      const response = await fetch(`/api/call-audio?clientId=${encodeURIComponent(clientId)}`, { credentials: "same-origin" });
      if (!response.ok) throw new Error("Could not load recordings.");
      setItems(((await response.json()) as { items: Recording[] }).items);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load recordings.");
    }
  }

  useEffect(() => {
    let alive = true;
    fetch(`/api/call-audio?clientId=${encodeURIComponent(clientId)}`, { credentials: "same-origin" })
      .then((response) => {
        if (!response.ok) throw new Error("Could not load recordings.");
        return response.json() as Promise<{ items: Recording[] }>;
      })
      .then((payload) => { if (alive) setItems(payload.items); })
      .catch((caught) => { if (alive) setError(caught instanceof Error ? caught.message : "Could not load recordings."); });
    return () => { alive = false; };
  }, [clientId]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio && speakerId && "setSinkId" in audio) {
      void (audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(speakerId).catch(() => undefined);
    }
  }, [speakerId]);

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    if (timerRef.current) window.clearInterval(timerRef.current);
  }, [previewUrl]);

  async function loadDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const devices = await navigator.mediaDevices.enumerateDevices();
    setMics(devices.filter((device) => device.kind === "audioinput"));
    setSpeakers(devices.filter((device) => device.kind === "audiooutput"));
  }

  async function startRecording() {
    if (!consent) {
      setError("Confirm you have the consent required to record this call first.");
      return;
    }
    setError(null);
    setMessage(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: micId ? { deviceId: { exact: micId } } : true,
      });
      streamRef.current = stream;
      await loadDevices();
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const next = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        setBlob(next);
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        setPreviewUrl(URL.createObjectURL(next));
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      };
      recorderRef.current = recorder;
      recorder.start();
      setSeconds(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    } catch {
      setError("Microphone access was unavailable. Check browser permission and try again.");
    }
  }

  function stopRecording() {
    recorderRef.current?.stop();
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = null;
    setRecording(false);
  }

  async function saveRecording() {
    if (!blob) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const form = new FormData();
      form.set("clientId", clientId);
      form.set("callLogId", callLogId);
      form.set("durationSeconds", String(seconds));
      form.set("audio", new File([blob], "call-recording.webm", { type: blob.type || "audio/webm" }));
      const response = await fetch("/api/call-audio", { method: "POST", body: form, credentials: "same-origin" });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Could not save recording.");
      setBlob(null);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      setSeconds(0);
      setMessage("Recording saved as MP3 against this client.");
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save recording.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Call recording" className="space-y-3 rounded-lg border p-4 sm:p-6">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Call recording</h2>
        <p className="text-sm text-muted-foreground">Record from your microphone, save as MP3 and listen back. Recordings are private to signed-in team members.</p>
      </div>
      <label className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
        <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} className="mt-0.5" />
        <span>Consent reminder: confirm everyone on the call knows and agrees that it is being recorded.</span>
      </label>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium text-muted-foreground">
          Microphone
          <NativeSelect aria-label="Microphone" value={micId} onChange={(event) => setMicId(event.target.value)} className={inputClass}>
            <option value="">Default microphone</option>
            {mics.map((device, index) => <option key={device.deviceId || index} value={device.deviceId}>{device.label || `Microphone ${index + 1}`}</option>)}
          </NativeSelect>
        </label>
        <label className="space-y-1 text-xs font-medium text-muted-foreground">
          Speaker (playback)
          <NativeSelect aria-label="Speaker" value={speakerId} onChange={(event) => setSpeakerId(event.target.value)} className={inputClass}>
            <option value="">Default speaker</option>
            {speakers.map((device, index) => <option key={device.deviceId || index} value={device.deviceId}>{device.label || `Speaker ${index + 1}`}</option>)}
          </NativeSelect>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!recording ? (
          <Button size="sm" type="button" onClick={() => void startRecording()} disabled={!consent || busy}>Start recording</Button>
        ) : (
          <Button size="sm" type="button" variant="destructive" onClick={stopRecording}>Stop recording</Button>
        )}
        {recording ? <span role="status" className="text-sm font-medium text-destructive">Recording {seconds}s</span> : null}
        {blob ? <Button size="sm" type="button" disabled={busy} onClick={() => void saveRecording()}>{busy ? "Converting to MP3…" : "Save MP3 to client"}</Button> : null}
      </div>
      {previewUrl ? (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">Preview before saving</p>
          <audio ref={audioRef} controls src={previewUrl} className="w-full" />
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {message ? <p role="status" className="text-sm text-success">{message}</p> : null}
      {items.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Saved recordings</h3>
          <ul className="space-y-2">
            {items.map((item) => (
              <li key={item.id} className="space-y-1 rounded-md border border-border p-2">
                <p className="text-xs text-muted-foreground">
                  Recorded by {item.recordedBy?.name ?? "Former member"} · {new Date(item.recordedAt).toLocaleString("en-IN")}
                  {item.durationSeconds ? ` · ${item.durationSeconds}s` : ""}
                </p>
                <audio controls preload="metadata" src={item.url} className="w-full" />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
