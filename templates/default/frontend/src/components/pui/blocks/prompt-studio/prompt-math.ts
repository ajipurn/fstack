const NAME = "[A-Za-z_][\\w.-]*";
const PLACEHOLDER = new RegExp(`\\{\\{\\s*(${NAME})\\s*\\}\\}`, "g");

export type Piece = { kind: "text"; text: string } | { kind: "var"; name: string };

/** Writes every placeholder as {{name}}, without inner spaces. */
export function normalize(text: string): string {
  return text.replace(PLACEHOLDER, "{{$1}}");
}

/** Splits normalized text into plain runs and placeholders. */
export function parse(text: string): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  for (const m of text.matchAll(PLACEHOLDER)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    out.push({ kind: "var", name: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

/** Variable names in order of first appearance. */
export function variablesIn(...texts: string[]): string[] {
  const seen = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(PLACEHOLDER)) seen.add(m[1]);
  return [...seen];
}

/** Fills placeholders with their values; a placeholder without a value stays as written. */
export function render(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => values[name] || whole);
}

export function formatCost(usd: number): string {
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)} s`;
}

const DAY = 86_400_000;

export function relativeDate(iso: string, now: number): string {
  const days = Math.floor((now - Date.parse(iso)) / DAY);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 14) return "last week";
  if (days < 30) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 60) return "last month";
  if (days < 365) return `${Math.floor(days / 30)} months ago`;
  return days < 730 ? "last year" : `${Math.floor(days / 365)} years ago`;
}

/* Word diff */

export type DiffRun = { kind: "same" | "add" | "del"; text: string };

export interface WordDiff {
  runs: DiffRun[];
  added: number;
  removed: number;
}

interface Words {
  words: string[];
  /** Whitespace before each word; `gaps[words.length]` is the trailing whitespace. */
  gaps: string[];
}

/** A blank line between paragraphs: it takes part in the diff like a word but never counts as one. */
const isBreak = (word: string) => /^\s/.test(word);

/** Words are runs of non-space characters, with every placeholder a word of its own. */
function words(text: string): Words {
  const out: Words = { words: [], gaps: [] };
  let gap = "";
  for (const m of text.matchAll(new RegExp(`\\{\\{${NAME}\\}\\}|\\s+|[^\\s{]+|\\{`, "g"))) {
    if (isBreak(m[0]) && !/\n[^\S\n]*\n/.test(m[0])) {
      gap += m[0];
      continue;
    }
    out.words.push(m[0]);
    out.gaps.push(gap);
    gap = "";
  }
  out.gaps.push(gap);
  return out;
}

type Op = { kind: "same" | "add" | "del"; i: number; j: number };

/** Longest common subsequence over words, after trimming the shared start and end. */
function ops(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const n = a.length - start - end;
  const m = b.length - start - end;
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i][j] = a[start + i] === b[start + j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: Op[] = [];
  for (let k = 0; k < start; k++) out.push({ kind: "same", i: k, j: k });
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      out.push({ kind: "same", i: start + i++, j: start + j++ });
    } else if (j >= m || (i < n && lcs[i + 1][j] >= lcs[i][j + 1])) {
      out.push({ kind: "del", i: start + i++, j: start + j });
    } else {
      out.push({ kind: "add", i: start + i, j: start + j++ });
    }
  }
  for (let k = end; k > 0; k--) out.push({ kind: "same", i: a.length - k, j: b.length - k });
  return out;
}

/** Splits a change's word indexes into leading blank lines, the change itself, and trailing blank lines. */
function edges(idx: number[], list: string[]): [number[], number[], number[]] {
  let s = 0;
  let e = idx.length;
  while (s < e && isBreak(list[idx[s]])) s++;
  while (e > s && isBreak(list[idx[e - 1]])) e--;
  return [idx.slice(0, s), idx.slice(s, e), idx.slice(e)];
}

/**
 * Diffs two texts word by word. Whitespace inside a change stays in it; whitespace at a change's
 * edges is kept as plain text, and a removal always sits before the addition that replaced it.
 */
export function wordDiff(before: string, after: string): WordDiff {
  const a = words(before);
  const b = words(after);
  const list = ops(a.words, b.words);
  const runs: DiffRun[] = [];
  const push = (kind: DiffRun["kind"], text: string) => {
    if (!text) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else runs.push({ kind, text });
  };
  let added = 0;
  let removed = 0;
  for (let k = 0; k < list.length; ) {
    const op = list[k];
    if (op.kind === "same") {
      push("same", b.gaps[op.j] + b.words[op.j]);
      k++;
      continue;
    }
    // One gap between two shared words: its removals, then its additions.
    const dels: number[] = [];
    const adds: number[] = [];
    for (; k < list.length && list[k].kind !== "same"; k++) {
      if (list[k].kind === "del") dels.push(list[k].i);
      else adds.push(list[k].j);
    }
    push("same", adds.length ? b.gaps[adds[0]] : a.gaps[dels[0]]);
    // Blank lines at a change's edges are layout: the new text's stay as plain text, the old text's go.
    const [addHead, addBody, addTail] = edges(adds, b.words);
    const [, delBody] = edges(dels, a.words);
    for (const j of addHead) push("same", b.words[j]);
    if (delBody.length) push("del", delBody.map((i, n) => (n ? a.gaps[i] : "") + a.words[i]).join(""));
    if (addBody.length) push("add", addBody.map((j, n) => (n ? b.gaps[j] : "") + b.words[j]).join(""));
    for (const j of addTail) push("same", b.gaps[j] + b.words[j]);
    removed += delBody.filter((i) => !isBreak(a.words[i])).length;
    added += addBody.filter((j) => !isBreak(b.words[j])).length;
  }
  push("same", b.gaps[b.words.length]);
  return { runs, added, removed };
}
