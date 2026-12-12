import { expect, it } from "vitest";
import type { Provider } from "../lib/types";
import { bare, catalogModels, letterMark, modelRefOf, pickerId, pickerModels, pickerProvider } from "./catalogModels";

it("names a model by its catalog name with the id under it, or by its id alone", () => {
  const [named, unnamed] = pickerModels("p1", [
    { id: "gpt-test-mini", name: "GPT Test Mini", context: 400000, input: 0.25, output: 2 },
    bare("made-up"),
  ]);
  expect(named).toEqual({
    id: "p1:gpt-test-mini",
    name: "GPT Test Mini",
    provider: "p1",
    blurb: "gpt-test-mini",
    context: 400000,
    price: { input: 0.25, output: 2 },
  });
  expect(unnamed).toEqual({ id: "p1:made-up", name: "made-up", provider: "p1", blurb: undefined, context: undefined, price: undefined });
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

it("tells apart one model id on two providers, and reads back a model id that holds a colon", () => {
  const ref = { provider: "3f2a", model: "anthropic.claude-test-v1:0" };
  expect(pickerId(ref)).not.toBe(pickerId({ ...ref, provider: "9c1d" }));
  expect(modelRefOf(pickerId(ref))).toEqual(ref);
});

it("lists every provider's models, with facts where they have loaded, and keeps an id typed in", () => {
  const providers = [
    { id: "a", name: "OpenAI", models: ["gpt-test"] },
    { id: "b", name: "Local", models: ["llama-test"] },
  ] as Provider[];
  const facts = [[{ id: "gpt-test", name: "GPT Test", context: 1000, input: 1, output: 2 }], undefined];
  const models = catalogModels(providers, facts, { provider: "b", model: "typed-in" });
  expect(models.map((m) => [m.id, m.name, m.provider])).toEqual([
    ["a:gpt-test", "GPT Test", "a"],
    ["b:llama-test", "llama-test", "b"],
    ["b:typed-in", "typed-in", "b"],
  ]);
  expect(catalogModels(providers, facts, { provider: "a", model: "gpt-test" })).toHaveLength(2);
});
