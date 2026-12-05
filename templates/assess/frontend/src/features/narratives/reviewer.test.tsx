// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanReviewer, readReviewer, useAsReviewer, writeReviewer } from "./reviewer";
import { ReviewerDialog } from "./ReviewerDialog";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  writeReviewer("");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the reviewer's name", () => {
  it("is kept tidy in this browser", () => {
    expect(cleanReviewer("  Jordan \n  Lee ")).toBe("Jordan Lee");
    expect(cleanReviewer("x".repeat(200))).toHaveLength(160);
    writeReviewer(" Jordan  Lee ");
    expect(readReviewer()).toBe("Jordan Lee");
    expect(localStorage.getItem("fstack-starter:narratives:reviewer")).toBe("Jordan Lee");
    writeReviewer("");
    expect(readReviewer()).toBe("");
  });

  it("is asked for once, then every write goes ahead with it", async () => {
    const done: string[] = [];
    function Probe() {
      const { reviewer, as, dialog } = useAsReviewer();
      return (
        <>
          <span data-testid="who">{reviewer}</span>
          <button type="button" onClick={() => as((name) => done.push(name))}>
            Approve
          </button>
          <ReviewerDialog {...dialog} />
        </>
      );
    }
    await act(() => root.render(<Probe />));
    const approve = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Approve")!;

    await act(() => approve().click());
    expect(done).toEqual([]);
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    expect(input).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "  Jordan   Lee ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.closest("form")!.requestSubmit();
    });
    expect(done).toEqual(["Jordan Lee"]);
    expect(readReviewer()).toBe("Jordan Lee");
    expect(host.querySelector('[data-testid="who"]')!.textContent).toBe("Jordan Lee");

    await act(() => approve().click());
    expect(done).toEqual(["Jordan Lee", "Jordan Lee"]);
  });
});
