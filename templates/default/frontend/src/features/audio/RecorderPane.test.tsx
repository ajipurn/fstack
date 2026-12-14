// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { RecorderPane } from "./RecorderPane";
import { useMicrophone } from "./useMicrophone";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

class Recorder {
  static isTypeSupported = () => true;
  state = "inactive";
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  start() {
    this.state = "recording";
  }
  pause() {
    this.state = "paused";
  }
  resume() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(["audio"], { type: "audio/webm" }) });
      this.onstop?.();
    });
  }
}

const stop = vi.fn();
const track = { stop, getSettings: () => ({ deviceId: "test" }), label: "Test mic" };
const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
const getUserMedia = vi.fn(async () => stream);
const upload = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ id: "saved", name: "Meeting.webm" }));
const onSaved = vi.fn();
let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
let mic: ReturnType<typeof useMicrophone>;

function Harness() {
  const recorder = useMicrophone();
  useEffect(() => {
    mic = recorder;
  }, [recorder]);
  return recorder.state === "idle" ? null : <RecorderPane mic={recorder} onSaved={onSaved} />;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("fetch", upload);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  router = createMemoryRouter([
    { path: "/", element: <Harness /> },
    { path: "/away", element: <div /> },
  ]);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
});

afterEach(async () => {
  await act(() => root.unmount());
  router.dispose();
  queryClient.clear();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function click(label: string) {
  const scope = document.querySelector('[role="alertdialog"]') ?? document;
  await act(async () => [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!.click());
}

it("excludes pauses, releases the mic and keeps the preview local until Save", async () => {
  const now = vi.spyOn(performance, "now").mockReturnValue(1000);
  await act(() => mic.start());
  now.mockReturnValue(3000);
  await click("Pause");
  now.mockReturnValue(9000);
  await click("Resume");
  now.mockReturnValue(10000);
  await click("Stop & preview");
  now.mockRestore();
  expect(mic.take?.seconds).toBe(3);
  expect(stop).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
  const name = document.querySelector("input:not([type=range])")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Meeting");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Save recording");
  expect(upload).toHaveBeenCalledOnce();
  expect(upload.mock.calls[0][0]).toBe("/api/uploads/recordings?name=Meeting.webm");
  expect(upload.mock.calls[0][1].body).toMatchObject({ name: "Meeting.webm", size: 5 });
  expect(onSaved).toHaveBeenCalledWith("saved");
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
});

it("keeps the preview on navigation cancel and discards without upload on confirmation", async () => {
  await act(() => mic.start());
  await click("Stop & preview");
  await act(() => router.navigate("/away"));
  await click("Cancel");
  expect(router.state.location.pathname).toBe("/");
  expect(mic.state).toBe("preview");
  await act(() => router.navigate("/away"));
  await click("Discard");
  expect(router.state.location.pathname).toBe("/away");
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  expect(upload).not.toHaveBeenCalled();
});

it("stops a stream granted after cancellation", async () => {
  let grant!: (value: typeof stream) => void;
  getUserMedia.mockReturnValueOnce(
    new Promise<typeof stream>((resolve) => {
      grant = resolve;
    }),
  );
  await act(async () => {
    void mic.start();
  });
  await click("Cancel");
  await act(async () => grant(stream));
  expect(stop).toHaveBeenCalledOnce();
  expect(mic.state).toBe("idle");
  expect(upload).not.toHaveBeenCalled();
});

it("stops an active recording without creating a preview or uploading on discard", async () => {
  await act(() => mic.start());
  await click("Discard");
  await click("Discard");
  expect(stop).toHaveBeenCalledOnce();
  expect(mic.state).toBe("idle");
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it("keeps the original take if the microphone is unavailable on a retake", async () => {
  await act(() => mic.start());
  await click("Stop & preview");
  const original = mic.take;
  getUserMedia.mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"));
  await act(() => mic.start());
  expect(mic.state).toBe("preview");
  expect(mic.take).toBe(original);
  expect(mic.problem).toMatch(/refused/);
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});
