import { describe, expect, it } from "vitest";
import { bytes, clock, ms, perMillion, tokens, usageOf, usd } from "./format";

describe("format", () => {
  it("prints small costs with enough precision", () => {
    expect(usd(0)).toBe("$0.00");
    expect(usd(1.234)).toBe("$1.23");
    expect(usd(0.00412)).toBe("$0.0041");
    expect(usd(0.00412, { precise: true })).toBe("$0.00412");
    expect(usd(null)).toBe("—");
  });

  it("compacts large token counts", () => {
    expect(tokens(9_999)).toBe("9,999");
    expect(tokens(1_250_000)).toBe("1.3M");
  });

  it("formats latency and per-million prices", () => {
    expect(ms(820)).toBe("820ms");
    expect(ms(2300)).toBe("2.3s");
    expect(perMillion(0.075)).toBe("$0.075");
    expect(perMillion(15)).toBe("$15.00");
  });
});

describe("clock", () => {
  it("reads as minutes and seconds, hours when there are some", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(7.9)).toBe("0:07");
    expect(clock(61.25)).toBe("1:01");
    expect(clock(3723)).toBe("1:02:03");
    expect(clock(null)).toBe("—");
    expect(clock(Number.NaN)).toBe("—");
  });
});

describe("bytes", () => {
  it("picks the unit", () => {
    expect(bytes(512)).toBe("512 B");
    expect(bytes(1536)).toBe("1.5 KB");
    expect(bytes(25 * 1024 * 1024)).toBe("25 MB");
    expect(bytes(undefined)).toBe("—");
  });
});

describe("usageOf", () => {
  const none = { input_tokens: 0, output_tokens: 0, audio_seconds: 0, characters: 0, images: 0 };
  it("shows tokens alone as a number, as the Tokens column did", () => {
    expect(usageOf({ ...none, input_tokens: 1200, output_tokens: 300 })).toBe("1,500");
    expect(usageOf(none)).toBe("0");
  });
  it("names the other units, tokens after them", () => {
    expect(usageOf({ ...none, audio_seconds: 61 })).toBe("1:01 audio");
    expect(usageOf({ ...none, characters: 2000 })).toBe("2,000 chars");
    expect(usageOf({ ...none, images: 2, output_tokens: 4100 })).toBe("2 images · 4,100 tok");
    expect(usageOf({ ...none, images: 1 })).toBe("1 image");
  });
});
