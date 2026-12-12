// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePageSize } from "../lib/pageSize";
import { Pagination } from "./Pagination";

vi.mock("../lib/sound", () => ({ play: () => {} }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

let page = 1;
function List({ total, disabled }: { total: number; disabled?: boolean }) {
  const [at, setAt] = useState(1);
  const [size, setSize] = usePageSize();
  const go = (next: number) => {
    page = next;
    setAt(next);
  };
  return <Pagination page={at} onPageChange={go} total={total} pageSize={size} onPageSizeChange={setSize} disabled={disabled} />;
}

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const current = () => host.querySelector('[aria-current="page"]')?.textContent;
const pages = () => [...host.querySelectorAll('button[aria-label^="Page "]')].map((b) => b.textContent);
const press = (element: HTMLElement) => act(() => element.click());

it("moves between pages and says which rows are shown", async () => {
  await act(() => root.render(<List total={300} />));
  expect(host.querySelector(".pagination-range")!.textContent).toBe("1–25 of 300");
  expect(pages()).toEqual(["1", "2", "3", "4", "5", "12"]);
  expect(button("Previous page").disabled).toBe(true);
  await press(button("Page 5"));
  expect(current()).toBe("5");
  expect(pages()).toEqual(["1", "4", "5", "6", "12"]);
  await press(button("Next page"));
  expect(page).toBe(6);
  await press(button("Page 12"));
  expect(button("Next page").disabled).toBe(true);
  expect(host.querySelector(".pagination-range")!.textContent).toBe("276–300 of 300");
});

it("keeps the first row in view when the rows per page change, and remembers the size", async () => {
  await act(() => root.render(<List total={612} />));
  await press(button("Page 5")); // rows 101–125
  // pui's Select is Radix's: it opens from the keyboard and picks with Enter.
  await act(() => host.querySelector<HTMLElement>("[role=combobox]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) => o.textContent?.includes("100 per page"));
  await act(() => option!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(page).toBe(2); // rows 101–200
  expect(localStorage.getItem("fstack-starter:page-size")).toBe("100");
  expect(host.querySelector(".pagination-range")!.textContent).toBe("101–200 of 612");
});

it("moves a page past the end to the last page when the total shrinks", async () => {
  const onPageChange = vi.fn();
  const render = (props: { page: number; total: number }) =>
    act(() => root.render(<Pagination {...props} pageSize={25} onPageChange={onPageChange} />));
  await render({ page: 12, total: 300 });
  expect(host.querySelector(".pagination-range")!.textContent).toBe("276–300 of 300");
  expect(onPageChange).not.toHaveBeenCalled();
  await render({ page: 12, total: 100 }); // a filter or a delete left four pages
  expect(onPageChange).toHaveBeenCalledExactlyOnceWith(4);
  await render({ page: 4, total: 100 });
  expect(current()).toBe("4");
  expect(onPageChange).toHaveBeenCalledOnce();
  await render({ page: 4, total: 0 }); // nothing to show: nothing to move
  expect(onPageChange).toHaveBeenCalledOnce();
});

it("keeps the first row in view when another tab changes the rows per page", async () => {
  await act(() => root.render(<List total={612} />));
  await press(button("Page 5")); // rows 101–125
  await act(() => {
    localStorage.setItem("fstack-starter:page-size", "50");
    window.dispatchEvent(new StorageEvent("storage", { key: "fstack-starter:page-size" }));
  });
  expect(page).toBe(3); // rows 101–150
  expect(host.querySelector(".pagination-range")!.textContent).toBe("101–150 of 612");
});

it("hides what it doesn't need and disables everything while busy", async () => {
  await act(() => root.render(<List total={0} />));
  expect(host.querySelector("nav")).toBeNull();
  await act(() => root.render(<List total={20} />));
  expect(host.querySelector("nav")!.textContent).toBe("1–20 of 20"); // one page, every size fits
  await act(() => root.render(<List total={80} disabled />));
  expect(pages()).toEqual(["1", "2", "3", "4"]);
  expect(host.querySelector("nav button:enabled")).toBeNull();
});
