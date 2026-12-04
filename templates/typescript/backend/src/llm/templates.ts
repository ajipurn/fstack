// Prompt templates use {{variable}} placeholders: lowercase, digits and underscores.

const NAME = "[a-z][a-z0-9_]{0,59}";
const placeholder = () => new RegExp("\\{\\{\\s*(" + NAME + ")\\s*\\}\\}", "g");

/** Variables in first-seen order across all templates. */
export function placeholders(...templates: string[]) {
  const seen = new Set<string>();
  for (const template of templates) {
    for (const match of template.matchAll(placeholder())) seen.add(match[1]);
  }
  return [...seen];
}

/** Reject stray braces like `{{ Name }}` or `{{x` that would silently not render. */
export function checkTemplate(template: string) {
  const remaining = template.replace(placeholder(), "");
  if (remaining.includes("{{") || remaining.includes("}}")) {
    return "Placeholders must look like {{variable_name}} (lowercase, digits, underscores).";
  }
  return null;
}

/** `{{ name }}` → `{{name}}`. */
export const normalize = (template: string) => template.replace(placeholder(), (_, name: string) => "{{" + name + "}}");

export function asText(value: unknown) {
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2) ?? String(value);
}

export function render(template: string, variables: Record<string, unknown>) {
  return template.replace(placeholder(), (_, name: string) => asText(variables[name] ?? ""));
}

export const missing = (required: string[], variables: Record<string, unknown>) =>
  required.filter((name) => !Object.hasOwn(variables, name));
