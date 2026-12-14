import { useEffect, useRef, useState } from "react";
import { microphoneProblem, recorderType, recordingName } from "./audio";

type Take = { url: string; file: File; seconds: number; peaks: number[] };
type State = "idle" | "starting" | "recording" | "paused" | "stopping" | "preview";

function release(stream: MediaStream | undefined) {
  stream?.getTracks().forEach((track) => {
    track.onended = null;
    track.stop();
  });
}

/** The recorder always sees one track, even when the input device changes. The graph
 * never connects to the speakers. Fall back to the microphone directly without Web Audio. */
function audioGraph(stream: MediaStream) {
  let context: AudioContext | undefined;
  try {
    context = new AudioContext();
    if (context.state !== "running") throw new Error("Audio context suspended");
    const audio = context;
    const analyser = audio.createAnalyser();
    analyser.fftSize = 2048;
    const samples = new Float32Array(analyser.fftSize);
    const output = context.createMediaStreamDestination();
    let source = context.createMediaStreamSource(stream);
    source.connect(analyser);
    analyser.connect(output);
    return {
      stream: output.stream,
      replace(next: MediaStream) {
        const replacement = audio.createMediaStreamSource(next);
        replacement.connect(analyser);
        source.disconnect();
        source = replacement;
      },
      level() {
        analyser.getFloatTimeDomainData(samples);
        let peak = 0;
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
        return Math.min(1, Math.sqrt(peak * 2));
      },
      close() {
        release(output.stream);
        void audio.close();
      },
    };
  } catch {
    void context?.close();
    return null;
  }
}

type Session = {
  input: MediaStream;
  graph: ReturnType<typeof audioGraph>;
  media: MediaRecorder;
  elapsed: number;
  started: number | null;
  timer: number;
  peaks: number[];
};

function elapsed(session: Session) {
  return session.elapsed + (session.started === null ? 0 : (performance.now() - session.started) / 1000);
}

function dispose(session: Session) {
  window.clearInterval(session.timer);
  session.media.onstop = session.media.ondataavailable = session.media.onerror = null;
  if (session.media.state !== "inactive") session.media.stop();
  release(session.input);
  session.graph?.close();
}

export function useMicrophone() {
  const [state, setState] = useState<State>("idle");
  const [take, setTake] = useState<Take | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState("");
  const [switching, setSwitching] = useState(false);
  const current = useRef<Session | null>(null);
  const request = useRef(0);
  const preview = useRef("");

  function releasePreview() {
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current = "";
  }

  useEffect(
    () => () => {
      request.current++;
      releasePreview();
      if (current.current) dispose(current.current);
      current.current = null;
    },
    [],
  );

  function discard() {
    request.current++;
    releasePreview();
    if (current.current) dispose(current.current);
    current.current = null;
    setTake(null);
    setProblem(null);
    setSwitching(false);
    setState("idle");
  }

  function stop() {
    const session = current.current;
    if (!session || session.media.state === "inactive") return;
    session.elapsed = elapsed(session);
    session.started = null;
    setState("stopping");
    session.media.stop();
  }

  function togglePause() {
    const session = current.current;
    if (!session) return;
    if (session.media.state === "recording") {
      session.media.pause();
      session.elapsed = elapsed(session);
      session.started = null;
      setState("paused");
    } else if (session.media.state === "paused") {
      session.media.resume();
      session.started = performance.now();
      setState("recording");
    }
  }

  async function switchDevice(id: string) {
    const session = current.current;
    if (!session?.graph || switching || id === device) return;
    setSwitching(true);
    setProblem(null);
    let next: MediaStream | undefined;
    try {
      next = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: id } } });
      if (current.current !== session || session.media.state === "inactive") return release(next);
      session.graph.replace(next);
      release(session.input);
      session.input = next;
      next.getAudioTracks()[0].onended = stop;
      setDevice(id);
    } catch (error) {
      release(next);
      if (current.current === session) setProblem(microphoneProblem(error));
    } finally {
      if (current.current === session) setSwitching(false);
    }
  }

  async function start() {
    if (state !== "idle" && state !== "preview") return;
    setProblem(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setProblem(microphoneProblem(new DOMException("No MediaRecorder", "NotSupportedError")));
      return;
    }
    const token = ++request.current;
    setState("starting");
    setSwitching(false);
    let input: MediaStream | undefined;
    let graph: Session["graph"] = null;
    try {
      input = await navigator.mediaDevices.getUserMedia({ audio: take && device ? { deviceId: { ideal: device } } : true });
      if (token !== request.current) return release(input);
      const track = input.getAudioTracks()[0];
      const id = track.getSettings().deviceId ?? "";
      setDevice(id);
      setDevices([]);
      graph = audioGraph(input);
      const type = recorderType((t) => MediaRecorder.isTypeSupported(t));
      const media = new MediaRecorder(graph?.stream ?? input, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];
      const date = new Date();
      const session: Session = { media, input, graph, elapsed: 0, started: performance.now(), peaks: [], timer: 0 };
      track.onended = stop;
      media.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      media.onerror = () => setProblem("Recording was interrupted. Check the audio before saving.");
      media.onstop = () => {
        if (current.current !== session) return;
        const seconds = elapsed(session);
        dispose(session);
        current.current = null;
        const mime = media.mimeType || chunks[0]?.type || type || "audio/webm";
        const file = new File(chunks, recordingName(date, mime), { type: mime.split(";")[0] });
        if (!file.size) {
          setProblem("No audio was captured. Try recording again.");
          setState("idle");
          return;
        }
        preview.current = URL.createObjectURL(file);
        setTake({ url: preview.current, file, seconds, peaks: session.peaks });
        setState("preview");
      };
      media.start(1000);
      current.current = session;
      releasePreview();
      if (graph) {
        const { level } = graph;
        session.timer = window.setInterval(() => {
          if (media.state === "recording") session.peaks.push(level());
        }, 50);
      }
      setTake(null);
      setState("recording");
      void navigator.mediaDevices
        .enumerateDevices?.()
        .then((items) => {
          if (current.current === session) setDevices(items.filter((d) => d.kind === "audioinput" && d.deviceId));
        })
        .catch(() => undefined);
    } catch (error) {
      release(input);
      graph?.close();
      if (token !== request.current) return;
      setState(take ? "preview" : "idle");
      setProblem(microphoneProblem(error));
    }
  }

  return {
    state,
    take,
    problem,
    start,
    stop,
    togglePause,
    discard,
    devices,
    device,
    switching,
    switchDevice,
    snapshot: () => {
      const session = current.current;
      return session
        ? {
            seconds: elapsed(session),
            peaks: session.peaks.slice(-120),
            label: session.input.getAudioTracks()[0]?.label || "Default microphone",
            selectable: !!session.graph,
          }
        : null;
    },
  };
}

export type MicrophoneState = ReturnType<typeof useMicrophone>;
