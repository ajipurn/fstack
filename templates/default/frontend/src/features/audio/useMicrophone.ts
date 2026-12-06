import { useEffect, useRef, useState } from "react";
import { microphoneProblem, recorderType, recordingName } from "./audio";

type MicState = "idle" | "starting" | "recording";

/**
 * Records from the microphone with MediaRecorder; `stop()` hands the recording to
 * `onRecorded` as a file. `problem` says why it couldn't start (no microphone, access
 * refused, a browser that can't record). Leaving the page stops it, and what was
 * recorded so far is still handed over.
 */
export function useMicrophone(onRecorded: (file: File) => void) {
  const [state, setState] = useState<MicState>("idle");
  const [since, setSince] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const gone = useRef(false);
  const deliver = useRef(onRecorded);
  useEffect(() => {
    deliver.current = onRecorded;
  });
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      recorder.current?.stop();
    };
  }, []);

  async function start() {
    if (state !== "idle") return;
    setProblem(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setProblem(microphoneProblem(new DOMException("No MediaRecorder", "NotSupportedError")));
      return;
    }
    setState("starting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      setState("idle");
      setProblem(microphoneProblem(error));
      return;
    }
    if (gone.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const type = recorderType((t) => MediaRecorder.isTypeSupported(t));
    const media = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    media.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    media.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      recorder.current = null;
      setState("idle");
      const mime = media.mimeType || type || "audio/webm";
      const blob = new Blob(chunks, { type: mime.split(";")[0] });
      if (blob.size) deliver.current(new File([blob], recordingName(new Date(), mime), { type: blob.type }));
    };
    media.start(1000);
    recorder.current = media;
    setSince(Date.now());
    setState("recording");
  }

  return { state, since, problem, start, stop: () => recorder.current?.stop() };
}
