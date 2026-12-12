import { expect, it } from "vitest";
import { bare, letterMark, pickerModels, pickerProvider } from "./catalogModels";

it("names a model by its catalog name with the id under it, or by its id alone", () => {
  const [named, unnamed] = pickerModels("p1", [
    { id: "gpt-test-mini", name: "GPT Test Mini", context: 400000, input: 0.25, output: 2 },
    bare("made-up"),
  ]);
  expect(named).toMatchObject({
    id: "gpt-test-mini",
    name: "GPT Test Mini",
    provider: "p1",
    blurb: "gpt-test-mini",
    context: 400000,
    price: { input: 0.25, output: 2 },
  });
  expect(named.description).toMatch(/recorded with their cost/);
  expect(unnamed).toMatchObject({ id: "made-up", name: "made-up", provider: "p1", blurb: undefined, context: undefined, price: undefined });
  expect(unnamed.description).toMatch(/recorded unpriced/);
});

it("leaves out what the catalog doesn't know, so nothing shows as $0.00", () => {
  const [half, free] = pickerModels("p1", [
    { id: "a", name: "a", context: null, input: 1, output: null },
    { id: "b", name: null, context: 8000, input: 0, output: 0 },
  ]);
  expect(half.price).toEqual({ input: 1, output: undefined });
  expect(half.blurb).toBeUndefined();
  expect(free.price).toEqual({ input: 0, output: 0 });
  expect(free.context).toBe(8000);
});

it("marks a provider with its initial", () => {
  expect(pickerProvider({ id: "p1", name: "openai" })).toMatchObject({ id: "p1", name: "openai" });
  const Mark = letterMark(" openai") as (props: object) => { props: { children: { props: { children: string } }[] } };
  const mark = Mark({});
  expect(mark.props.children[1].props.children).toBe("O");
});
