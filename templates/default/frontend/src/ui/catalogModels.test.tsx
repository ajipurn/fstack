import { MODEL_MARKS } from "@/components/pui/model-marks/model-marks";
import { expect, it } from "vitest";
import type { Provider, ProviderKind } from "../lib/types";
import { bare, catalogModels, effortOf, letterMark, modelRefOf, pickerId, pickerModels, pickerProvider, providerMark } from "./catalogModels";

it("names a model by its catalog name with the id under it, or by its id alone", () => {
  const [named, unnamed] = pickerModels("p1", [
    { id: "gpt-test-mini", name: "GPT Test Mini", context: 400000, input: 0.25, output: 2, reasoning: false },
    bare("made-up"),
  ]);
  expect(named).toEqual({
    id: "p1:gpt-test-mini",
    name: "GPT Test Mini",
    provider: "p1",
    mark: MODEL_MARKS.openai,
    blurb: "gpt-test-mini",
    context: 400000,
    price: { input: 0.25, output: 2 },
  });
  // A model pui doesn't know the maker of wears its provider's mark (no mark of its own).
  expect(unnamed).toEqual({ id: "p1:made-up", name: "made-up", provider: "p1", mark: undefined, blurb: undefined, context: undefined, price: undefined });
});

it("leaves out what the catalog doesn't know, so nothing shows as $0.00", () => {
  const [half, free] = pickerModels("p1", [
    { id: "a", name: "a", context: null, input: 1, output: null, reasoning: false },
    { id: "b", name: null, context: 8000, input: 0, output: 0, reasoning: false },
  ]);
  expect(half.price).toEqual({ input: 1, output: undefined });
  expect(half.blurb).toBeUndefined();
  expect(free.price).toEqual({ input: 0, output: 0 });
  expect(free.context).toBe(8000);
});

it("marks a model by its maker, also behind a platform", () => {
  const marks = pickerModels("p1", ["us.anthropic.claude-test-v1:0", "@cf/meta/llama-test", "gemini-test"].map(bare)).map((m) => m.mark);
  expect(marks).toEqual([MODEL_MARKS.claude, MODEL_MARKS.meta, MODEL_MARKS.gemini]);
});

it("marks a provider with its platform's logo, or its initial for another endpoint", () => {
  const mark = (kind: ProviderKind, base_url = "", name = "Mine") => providerMark({ name, kind, base_url });
  expect(mark("openai")).toBe(MODEL_MARKS.openai);
  expect(mark("openai", "https://api.openai.com/v1")).toBe(MODEL_MARKS.openai);
  expect(mark("anthropic")).toBe(MODEL_MARKS.anthropic);
  expect(mark("bedrock")).toBe(MODEL_MARKS.bedrock);
  expect(mark("openai", "https://bedrock-mantle.us-east-1.api.aws/v1")).toBe(MODEL_MARKS.bedrock);
  expect(mark("google")).toBe(MODEL_MARKS.gemini);
  expect(mark("openai", `https://api.cloudflare.com/client/v4/accounts/${"a".repeat(32)}/ai/v1`)).toBe(MODEL_MARKS["workers-ai"]);
  expect(mark("openai", "https://acme.openai.azure.com/openai/v1")).toBe(MODEL_MARKS["azure-ai"]);
  expect(mark("anthropic", "https://acme.services.ai.azure.com/anthropic")).toBe(MODEL_MARKS["azure-ai"]);
  // An OpenAI-compatible endpoint elsewhere (a local server, a gateway) isn't OpenAI.
  const local = mark("openai", "http://localhost:11434/v1", "ollama");
  expect(local).toBe(letterMark("Ollama"));
  expect(pickerProvider({ id: "p1", name: "OpenAI", kind: "openai", base_url: "" })).toEqual({ id: "p1", name: "OpenAI", mark: MODEL_MARKS.openai });

  const Letter = letterMark(" openai") as (props: object) => { props: { children: { props: { children: string } }[] } };
  expect(Letter({}).props.children[1].props.children).toBe("O");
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
  const facts = [[{ id: "gpt-test", name: "GPT Test", context: 1000, input: 1, output: 2, reasoning: false }], undefined];
  const models = catalogModels(providers, facts, { provider: "b", model: "typed-in" });
  expect(models.map((m) => [m.id, m.name, m.provider])).toEqual([
    ["a:gpt-test", "GPT Test", "a"],
    ["b:llama-test", "llama-test", "b"],
    ["b:typed-in", "typed-in", "b"],
  ]);
  expect(catalogModels(providers, facts, { provider: "a", model: "gpt-test" })).toHaveLength(2);
});

it("offers an effort on the reasoning models the backend sends one to", () => {
  const listed = [
    { ...bare("gpt-6-luna"), reasoning: true },
    bare("gpt-4.1-mini"),
    { ...bare("gemini-2.5-pro"), reasoning: true },
    { ...bare("gemini-3-pro"), reasoning: true },
  ];
  expect(pickerModels("p1", listed, "openai").map((m) => m.effort?.default)).toEqual(["medium", undefined, "medium", "medium"]);
  expect(pickerModels("p1", listed, "google").map((m) => m.effort?.default)).toEqual([undefined, undefined, undefined, "high"]);
  expect(pickerModels("p1", listed).every((m) => !m.effort)).toBe(true); // no kind, no effort
  expect(effortOf("bedrock", "us.anthropic.claude-test")?.default).toBe("high");
  expect(effortOf("bedrock", "meta.llama-test")).toBeUndefined();
});
