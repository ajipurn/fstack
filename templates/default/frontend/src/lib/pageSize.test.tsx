// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PAGE_SIZES, readPageSize, usePageSize, writePageSize } from "./pageSize";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

it("keeps one size per browser, or one per scope, and ignores sizes not offered", () => {
  expect(readPageSize()).toBe(PAGE_SIZES[0]);
  writePageSize(50);
  expect(readPageSize()).toBe(50);
  expect(readPageSize("calls")).toBe(PAGE_SIZES[0]);
  writePageSize(100, "calls");
  expect(readPageSize("calls")).toBe(100);
  expect(readPageSize()).toBe(50);
  writePageSize(7);
  expect(readPageSize()).toBe(PAGE_SIZES[0]);
  expect(readPageSize(undefined, [10, 20])).toBe(10);
});

it("keeps the size for the tab when storage refuses it", () => {
  const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  writePageSize(100, "private");
  expect(readPageSize("private")).toBe(100);
  refuse.mockRestore();
});

it("re-renders every table using it, in this tab and when another tab changes it", async () => {
  function Probe({ name }: { name: string }) {
    const [size, setSize] = usePageSize();
    return (
      <button type="button" name={name} onClick={() => setSize(100)}>
        {size}
      </button>
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(() =>
    root.render(
      <>
        <Probe name="calls" />
        <Probe name="jobs" />
      </>,
    ),
  );
  const sizes = () => [...host.querySelectorAll("button")].map((b) => b.textContent);
  expect(sizes()).toEqual(["25", "25"]);
  await act(() => host.querySelector<HTMLButtonElement>("button[name=calls]")!.click());
  expect(sizes()).toEqual(["100", "100"]);
  // Another tab wrote it: a storage event arrives.
  localStorage.setItem("fstack-starter:page-size", "50");
  await act(() => window.dispatchEvent(new StorageEvent("storage", { key: "fstack-starter:page-size" })));
  expect(sizes()).toEqual(["50", "50"]);
  await act(() => root.unmount());
});
