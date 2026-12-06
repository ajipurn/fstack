import { describe, expect, it } from "vitest";
import type { Provider } from "../../lib/types";
import { capable, isTranscribing, microphoneProblem, recorderType, recordingName, transcriptStatus, validLanguage, voicesFor } from "./audio";

const provider = (patch: Partial<Provider>): Provider =>
  ({
    id: "p",
    name: "P",
    kind: "openai",
    enabled: true,
    media_support: { transcribe: null, speech: null },
    media_models: { transcribe: [], speech: [] },
    ...patch,
  }) as Provider;

describe("capable", () => {
  it("keeps the enabled providers that can do it", () => {
    const providers = [
      provider({ id: "a" }),
      provider({ id: "b", enabled: false }),
      provider({ id: "c", media_support: { transcribe: "Anthropic providers can't transcribe audio here yet.", speech: null } }),
    ];
    expect(capable(providers, "transcribe").map((p) => p.id)).toEqual(["a"]);
    expect(capable(providers, "speech").map((p) => p.id)).toEqual(["a", "c"]);
    expect(capable(undefined, "speech")).toEqual([]);
  });
});

it("knows each kind's voices, and none for the rest", () => {
  expect(voicesFor("openai")).toContain("alloy");
  expect(voicesFor("google")[0]).toBe("Kore");
  expect(voicesFor("anthropic")).toEqual([]);
  expect(voicesFor(undefined)).toEqual([]);
});

it("takes a language code as the API does", () => {
  for (const ok of ["en", "pt", "fil", "en-US", "zh_Hant"]) expect(validLanguage(ok)).toBe(true);
  for (const wrong of ["", "e", "english", "en-", "en US"]) expect(validLanguage(wrong)).toBe(false);
});

describe("transcriptStatus", () => {
  it("labels every status, and how a stopped job stopped", () => {
    expect(transcriptStatus("running", "running")).toEqual({ label: "Transcribing", tone: "info" });
    expect(transcriptStatus("completed", "succeeded").tone).toBe("ok");
    expect(transcriptStatus("failed", "failed")).toEqual({ label: "Failed", tone: "danger" });
    expect(transcriptStatus("failed", "interrupted")).toEqual({ label: "Interrupted", tone: "warn" });
    expect(transcriptStatus("failed", "cancelled").label).toBe("Cancelled");
    expect(transcriptStatus("paused", null)).toEqual({ label: "paused", tone: "neutral" });
  });
  it("follows queued and running ones", () => {
    expect(["queued", "running", "completed", "failed"].filter(isTranscribing)).toEqual(["queued", "running"]);
  });
});

it("records in the first format the browser takes", () => {
  expect(recorderType((type) => type.startsWith("audio/webm"))).toBe("audio/webm;codecs=opus");
  expect(recorderType((type) => type === "audio/mp4")).toBe("audio/mp4");
  expect(recorderType(() => false)).toBeUndefined();
});

it("names a microphone recording by when it was made, in its format", () => {
  const at = new Date(2026, 11, 6, 8, 5);
  expect(recordingName(at, "audio/webm;codecs=opus")).toBe("Microphone 2026-12-06 08.05.webm");
  expect(recordingName(at, "audio/mp4")).toBe("Microphone 2026-12-06 08.05.m4a");
  expect(recordingName(at, "audio/ogg;codecs=opus")).toBe("Microphone 2026-12-06 08.05.ogg");
  expect(recordingName(at, "")).toBe("Microphone 2026-12-06 08.05.webm");
});

it("says why the microphone can't be used", () => {
  expect(microphoneProblem(new DOMException("denied", "NotAllowedError"))).toMatch(/refused/);
  expect(microphoneProblem(new DOMException("none", "NotFoundError"))).toBe("No microphone was found.");
  expect(microphoneProblem(new DOMException("old", "NotSupportedError"))).toMatch(/can't record/);
  expect(microphoneProblem("anything")).toBe("The microphone couldn't be started.");
});
