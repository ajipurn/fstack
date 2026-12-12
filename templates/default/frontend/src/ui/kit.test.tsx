// @vitest-environment happy-dom
import { act, createRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionBar } from "./ActionBar";
import { AudioPlayer, type PlayerHandle } from "./AudioPlayer";
import { SaveBar } from "./SaveBar";

vi.mock("../lib/sound", () => ({ play: () => {} }));
vi.mock("./Morph", () => ({ Morph: ({ children }: { children: string | number }) => String(children) }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (node: ReactNode) => act(() => root.render(node));
const buttonNamed = (name: string, within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name)!;

describe("SaveBar", () => {
  it("shows while dirty, saves with the button or the shortcut, and says what failed", async () => {
    const save = vi.fn();
    const discard = vi.fn();
    const bar = (props: { dirty: boolean; pending?: boolean; error?: string }) =>
      render(<SaveBar {...props} count={2} onSave={save} onDiscard={discard} />);
    await bar({ dirty: false });
    const el = () => host.querySelector(".save-bar")!;
    expect(el().hasAttribute("data-show")).toBe(false);
    expect(el().hasAttribute("inert")).toBe(true);
    await bar({ dirty: true });
    expect(el().hasAttribute("data-show")).toBe(true);
    expect(host.querySelector("[role=status]")!.textContent).toBe("2 unsaved changes");
    await act(() => buttonNamed("Save changes").click());
    await act(() => buttonNamed("Discard").click());
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, cancelable: true }));
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(discard).toHaveBeenCalledOnce();

    await bar({ dirty: true, pending: true });
    expect(host.querySelector("[role=status]")!.textContent).toBe("Saving…");
    expect(buttonNamed("Discard").disabled).toBe(true);
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true }));
    });
    expect(save).toHaveBeenCalledTimes(2); // not while saving

    await bar({ dirty: true, error: "Someone else changed this prompt." });
    expect(el().hasAttribute("data-error")).toBe(true);
    expect(host.querySelector("[role=status]")!.textContent).toBe("Someone else changed this prompt.");
  });
});

describe("ActionBar", () => {
  it("floats while rows are ticked and clears them", async () => {
    function Probe() {
      const [count, setCount] = useState(3);
      return (
        <ActionBar count={count} onClear={() => setCount(0)} label="Selected calls">
          <button type="button">Export</button>
        </ActionBar>
      );
    }
    await render(<Probe />);
    const bar = document.body.querySelector<HTMLElement>(".action-bar")!;
    expect(host.contains(bar)).toBe(false); // portalled to the body
    expect(bar.hasAttribute("data-open")).toBe(true);
    expect(bar.querySelector("[role=group]")!.getAttribute("aria-label")).toBe("Selected calls");
    expect(bar.querySelector(".action-bar-count")!.textContent).toBe("3 selected");
    await act(() => buttonNamed("Clear", bar).click());
    expect(bar.hasAttribute("data-open")).toBe(false);
    expect(bar.hasAttribute("inert")).toBe(true);
    // The count stays while the bar slides away.
    expect(bar.querySelector(".action-bar-count")!.textContent).toBe("3 selected");
  });

  it("clears on Escape", async () => {
    const clear = vi.fn();
    await render(
      <ActionBar count={2} onClear={clear}>
        <button type="button">Delete</button>
      </ActionBar>,
    );
    const button = buttonNamed("Delete", document.body);
    await act(() => {
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(clear).toHaveBeenCalledOnce();
  });

  it("hands focus back to where it came from as it closes", async () => {
    function Probe() {
      const [count, setCount] = useState(2);
      const [rowGone, setRowGone] = useState(false);
      return (
        <>
          <div role="grid" tabIndex={-1} aria-label="Rows">
            {!rowGone && (
              <button type="button" onClick={() => setCount(2)}>
                Row
              </button>
            )}
          </div>
          <ActionBar count={count} onClear={() => setCount(0)}>
            <button type="button" onClick={() => setCount(0)}>
              Archive
            </button>
            <button
              type="button"
              onClick={() => {
                setRowGone(true);
                setCount(0);
              }}
            >
              Delete
            </button>
          </ActionBar>
        </>
      );
    }
    await render(<Probe />);
    const bar = document.body.querySelector<HTMLElement>(".action-bar")!;
    const escape = () => {
      buttonNamed("Archive", bar).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    };
    const closers = [() => buttonNamed("Clear", bar).click(), () => buttonNamed("Archive", bar).click(), escape];
    for (const close of closers) {
      const row = buttonNamed("Row");
      await act(() => row.click()); // ticks again: the bar opens
      expect(bar.hasAttribute("inert")).toBe(false);
      row.focus();
      buttonNamed("Archive", bar).focus(); // Tab into the bar
      await act(close);
      expect(bar.hasAttribute("inert")).toBe(true);
      expect(document.activeElement).toBe(row);
    }
    // Focus the user moved on from the bar stays where they put it.
    const grid = host.querySelector<HTMLElement>("[role=grid]")!;
    await act(() => buttonNamed("Row").click());
    buttonNamed("Row").focus();
    buttonNamed("Archive", bar).focus();
    grid.focus();
    await act(() => buttonNamed("Archive", bar).click());
    expect(document.activeElement).toBe(grid);
    // The row it came from is gone (deleted): its grid takes focus.
    await act(() => buttonNamed("Row").click());
    buttonNamed("Row").focus();
    buttonNamed("Delete", bar).focus();
    await act(() => buttonNamed("Delete", bar).click());
    expect(document.activeElement).toBe(grid);
  });
});

describe("SaveBar focus", () => {
  it("hands focus back to the field once saved or discarded", async () => {
    let drop = false;
    function Probe() {
      const [value, setValue] = useState("");
      const [saved, setSaved] = useState("");
      const save = () => {
        // A browser blurs a button disabled under focus (Save, once nothing is dirty).
        if (drop) (document.activeElement as HTMLElement | null)?.blur();
        setSaved(value);
      };
      return (
        <>
          <input aria-label="Name" value={value} onChange={(event) => setValue(event.target.value)} />
          <SaveBar dirty={value !== saved} onSave={save} onDiscard={() => setValue(saved)} />
        </>
      );
    }
    await render(<Probe />);
    const input = host.querySelector("input")!;
    const bar = host.querySelector<HTMLElement>(".save-bar")!;
    const cases = [
      ["Save changes", false],
      ["Discard", false],
      ["Save changes", true],
    ] as const;
    for (const [name, dropping] of cases) {
      drop = dropping;
      input.focus();
      await act(() => {
        // React's onChange follows the native value setter + an input event.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, `${input.value}x`);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(bar.hasAttribute("inert")).toBe(false);
      buttonNamed(name, bar).focus();
      await act(() => buttonNamed(name, bar).click());
      expect(bar.hasAttribute("inert")).toBe(true);
      expect(document.activeElement).toBe(input);
    }
  });
});

describe("AudioPlayer", () => {
  it("seeks from outside, and players of one source share their position", async () => {
    const RealAudio = window.Audio;
    const made: HTMLAudioElement[] = [];
    vi.stubGlobal("Audio", function Audio() {
      const el = new RealAudio();
      made.push(el);
      return el;
    });
    const ref = createRef<PlayerHandle>();
    await render(
      <>
        <AudioPlayer src="/api/files/a" duration={90} label="Interview" ref={ref} />
        <AudioPlayer src="/api/files/a" duration={90} label="Interview" peaks={null} />
      </>,
    );
    const [first, second] = [...host.querySelectorAll<HTMLInputElement>("input[type=range]")];
    expect(first.getAttribute("aria-label")).toBe("Seek Interview");
    expect(buttonNamed("").getAttribute("aria-label")).toBe("Play Interview");
    expect(host.querySelectorAll(".scrubber-tall")).toHaveLength(1); // room kept for a waveform on its way

    await act(() => ref.current!.seek(61, false));
    expect(first.value).toBe("61");
    expect(first.getAttribute("aria-valuetext")).toBe("1:01 of 1:30");
    expect(first.style.getPropertyValue("--p")).toBe(String(61 / 90));
    expect(made).toHaveLength(1);
    await act(() => made[0].dispatchEvent(new Event("seeked"))); // the browser says the seek landed
    expect(second.getAttribute("aria-valuetext")).toBe("1:01 of 1:30");
    await act(() => ref.current!.seek(500, false));
    expect(first.getAttribute("aria-valuetext")).toBe("1:30 of 1:30");
  });
});
