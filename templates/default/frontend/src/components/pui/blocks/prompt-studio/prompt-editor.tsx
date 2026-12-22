import { createEditHistory } from "../../lib/edit-history";
import { isComposing } from "@ui-sdk/core";
import { useEffect, useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent } from "react";
import { usePuiPortalProps } from "../../theme/theme";
import { createPortal } from "react-dom";
import { normalize, parse } from "./prompt-math";
import { Plus } from "./icons";
import { cx } from "./parts";
import styles from "./prompt-studio.module.css";

export interface PromptEditorProps extends Omit<HTMLAttributes<HTMLDivElement>, "onChange" | "onSubmit" | "children"> {
  /** The template text, with placeholders written as {{name}}. */
  value: string;
  /** Called with the new text after every edit. */
  onChange: (value: string) => void;
  /** Names offered after typing {{. */
  variables: string[];
  /** Colour slot (1 to 4) for a variable. */
  toneOf: (name: string) => number;
  /** Accessible name of the text box. */
  label: string;
  /** Variables without a value; their chips draw a dashed outline. */
  missing?: string[];
  /** A variable to light up. */
  activeVariable?: string | null;
  /** Flashes every chip of a variable once; a new `at` flashes again. */
  flash?: { name: string; at: number } | null;
  onChipClick?: (name: string) => void;
  /** Called on Mod+Enter. */
  onSubmit?: () => void;
  placeholder?: string;
  /** Shows the text without letting it change; Mod+Enter still submits. */
  readOnly?: boolean;
}

/* The string is the model. Every edit is applied to the string and the DOM is rebuilt from it, so a
   chip is one atomic {{name}} token: it cannot be split, and copy and paste keep the braces. A
   zero-width space sits next to a chip at a line's edge so the caret has somewhere to land. */

const ZW = "​";
const CHIP_BEFORE = /\{\{[A-Za-z_][\w.-]*\}\}$/;
const CHIP_AFTER = /^\{\{[A-Za-z_][\w.-]*\}\}/;
const OPEN_BRACES = /\{\{\s*([A-Za-z_][\w.-]*)?$/;
const TYPING_PAUSE = 600;

const isChip = (n: Node): n is HTMLElement => n instanceof HTMLElement && n.dataset.var !== undefined;

/** Length a DOM node stands for in the string. */
function lengthOf(n: Node): number {
  if (n.nodeType === Node.TEXT_NODE) return (n as Text).data.replaceAll(ZW, "").length;
  if (isChip(n)) return n.dataset.var!.length + 4;
  if (n.nodeName === "BR") return 1;
  return [...n.childNodes].reduce((sum, c) => sum + lengthOf(c), 0);
}

function serialize(n: Node): string {
  if (n.nodeType === Node.TEXT_NODE) return (n as Text).data.replaceAll(ZW, "");
  if (isChip(n)) return `{{${n.dataset.var}}}`;
  if (n.nodeName === "BR") return "\n";
  return [...n.childNodes].map(serialize).join("");
}

/** String offset of a DOM point inside `root`. */
function toOffset(root: Node, node: Node, offset: number): number {
  if (node === root) return [...root.childNodes].slice(0, offset).reduce((sum, c) => sum + lengthOf(c), 0);
  let pos = 0;
  for (const child of root.childNodes) {
    if (child === node || child.contains(node)) {
      if (child.nodeType === Node.TEXT_NODE) return pos + (child as Text).data.slice(0, offset).replaceAll(ZW, "").length;
      if (isChip(child)) return pos + lengthOf(child);
      return pos + toOffset(child, node, offset);
    }
    pos += lengthOf(child);
  }
  return pos;
}

/** DOM point for a string offset; a caret beside a chip lands past its zero-width space. */
function toPoint(root: HTMLElement, pos: number): [Node, number] {
  let left = pos;
  for (const child of root.childNodes) {
    const len = lengthOf(child);
    if (child.nodeType === Node.TEXT_NODE && left <= len) {
      const data = (child as Text).data;
      let seen = 0;
      let i = 0;
      while (i < data.length && (seen < left || data[i] === ZW)) {
        if (data[i] !== ZW) seen++;
        i++;
      }
      return [child, i];
    }
    if (!(child.nodeType === Node.TEXT_NODE) && left < len) return [root, [...root.childNodes].indexOf(child) + 1];
    left -= len;
  }
  return [root, root.childNodes.length];
}

/** Rebuilds the editor's DOM from the string. */
function build(root: HTMLElement, value: string) {
  const pieces = parse(value);
  const parts: (string | { name: string })[] = [];
  pieces.forEach((p, i) => {
    if (p.kind === "text") return parts.push(p.text);
    const prev = pieces[i - 1];
    const next = pieces[i + 1];
    if (!prev || prev.kind === "var" || prev.text.endsWith("\n")) parts.push(ZW);
    parts.push({ name: p.name });
    if (!next || (next.kind === "text" && next.text.startsWith("\n"))) parts.push(ZW);
  });
  if (value.endsWith("\n")) parts.push(ZW);
  const frag = document.createDocumentFragment();
  let text = "";
  const flush = () => {
    if (text) frag.append(text);
    text = "";
  };
  for (const part of parts) {
    if (typeof part === "string") {
      text += part;
      continue;
    }
    flush();
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.dataset.var = part.name;
    chip.className = styles.varChip;
    chip.textContent = part.name;
    frag.append(chip);
  }
  flush();
  root.replaceChildren(frag);
  root.dataset.empty = String(value === "");
}

interface Snapshot {
  value: string;
  caret: number;
}

interface Suggest {
  from: number;
  /** Known variables that match, then the typed name when it is new. */
  items: { name: string; add?: boolean }[];
  active: number;
  x: number;
  y: number;
}

/**
 * A plain-text contenteditable where {{variables}} are atomic chips. Typing {{ opens a list of known
 * variables; Backspace and Delete take a chip whole; Mod+Z and Shift+Mod+Z undo and redo, with
 * typing inside a short pause kept as one step.
 */
export function PromptEditor({
  value,
  onChange,
  variables,
  toneOf,
  label,
  missing,
  activeVariable = null,
  flash = null,
  onChipClick,
  onSubmit,
  placeholder,
  readOnly = false,
  className,
  onKeyDown,
  ...rest
}: PromptEditorProps) {
  const portal = usePuiPortalProps();
  const listId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const model = useRef(value);
  const [history] = useState(() => createEditHistory<Snapshot>(
    { value, caret: 0 }, { limit: 200, groupDelay: TYPING_PAUSE },
  ));
  const dismissed = useRef<number | null>(null);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  const props = useRef({ onChange, variables, toneOf, missing, activeVariable });
  props.current = { onChange, variables, toneOf, missing, activeVariable };

  /** Tones, missing values and the lit variable, written straight onto the chips. */
  const decorate = () => {
    const { toneOf, missing, activeVariable } = props.current;
    for (const chip of ref.current?.querySelectorAll<HTMLElement>("[data-var]") ?? []) {
      const name = chip.dataset.var!;
      chip.dataset.tone = String(toneOf(name));
      chip.toggleAttribute("data-missing", !!missing?.includes(name));
      chip.toggleAttribute("data-active", activeVariable === name);
    }
  };

  const selection = (): [number, number] => {
    const root = ref.current;
    const sel = getSelection();
    if (!root || !sel?.rangeCount || !root.contains(sel.anchorNode)) return [model.current.length, model.current.length];
    const a = toOffset(root, sel.anchorNode!, sel.anchorOffset);
    const f = toOffset(root, sel.focusNode!, sel.focusOffset);
    return [Math.min(a, f), Math.max(a, f)];
  };

  const placeCaret = (pos: number) => {
    const root = ref.current;
    if (!root || document.activeElement !== root) return;
    const [node, offset] = toPoint(root, pos);
    getSelection()?.setBaseAndExtent(node, offset, node, offset);
  };

  const refreshSuggest = () => {
    const root = ref.current;
    if (!root || document.activeElement !== root) return setSuggest(null);
    const [start, end] = selection();
    const m = start === end ? model.current.slice(0, start).match(OPEN_BRACES) : null;
    if (!m || dismissed.current === m.index) return setSuggest(null);
    dismissed.current = null;
    const typed = m[1] ?? "";
    const known = props.current.variables;
    const items: Suggest["items"] = known.filter((n) => n.toLowerCase().startsWith(typed.toLowerCase())).map((name) => ({ name }));
    if (typed && !known.includes(typed)) items.push({ name: typed, add: true });
    if (!items.length) return setSuggest(null);
    const range = getSelection()!.getRangeAt(0);
    const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
    setSuggest((cur) => ({ from: m.index!, items, active: cur && cur.from === m.index ? Math.min(cur.active, items.length - 1) : 0, x: rect.left - 10, y: rect.bottom + 6 }));
  };

  /** Puts a new string in place: history, normalisation, DOM, caret, callback. */
  const commit = (next: string, caret: number, typing: boolean, before: number) => {
    history.current.caret = before;
    const snap = { value: normalize(next), caret: normalize(next.slice(0, caret)).length };
    history.record(snap, typing ? "type" : undefined);
    show(snap.value, snap.caret);
  };

  const show = (next: string, caret: number) => {
    model.current = next;
    if (ref.current) build(ref.current, next);
    decorate();
    placeCaret(caret);
    props.current.onChange(next);
    refreshSuggest();
  };

  const travel = (direction: "undo" | "redo") => {
    history.current.caret = selection()[0];
    const snap = history[direction]();
    if (snap) show(snap.value, snap.caret);
  };
  const undo = () => travel("undo");
  const redo = () => travel("redo");

  const insert = (text: string, typing = false) => {
    const [start, end] = selection();
    const v = model.current;
    commit(v.slice(0, start) + text + v.slice(end), start + text.length, typing, start);
  };

  const remove = (from: number, to: number, before: number) => {
    if (from === to) return;
    const v = model.current;
    commit(v.slice(0, from) + v.slice(to), from, false, before);
  };

  /** Option+Backspace or Ctrl+Backspace: the word, chip or punctuation run before the caret. */
  const removeWord = () => {
    const [start, end] = selection();
    if (start !== end) return remove(start, end, start);
    const m = model.current.slice(0, start).match(/(?:\{\{[A-Za-z_][\w.-]*\}\}|[\w'’]+|[^\w\s]+)?\s*$/)!;
    remove(start - m[0].length, start, start);
  };

  const choose = (name: string) => {
    if (!suggest) return;
    const [start] = selection();
    const v = model.current;
    const chip = `{{${name}}}`;
    commit(v.slice(0, suggest.from) + chip + v.slice(start), suggest.from + chip.length, false, start);
    setSuggest(null);
  };

  // Outside changes to the value rebuild the DOM; our own edits already match it.
  useLayoutEffect(() => {
    if (value === model.current && ref.current?.dataset.empty !== undefined) return;
    const caret = Math.min(selection()[0], value.length);
    history.reset({ value, caret });
    model.current = value;
    if (ref.current) build(ref.current, value);
    decorate();
    placeCaret(caret);
  }, [history, value]);

  useLayoutEffect(decorate, [missing, activeVariable, toneOf]);

  useEffect(() => {
    if (!flash) return;
    for (const chip of ref.current?.querySelectorAll<HTMLElement>(`[data-var="${CSS.escape(flash.name)}"]`) ?? []) {
      chip.removeAttribute("data-flash");
      void chip.offsetWidth;
      chip.setAttribute("data-flash", "");
    }
  }, [flash?.at]);

  // Native input events: every edit is applied to the string, never to the DOM.
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const onBeforeInput = (e: InputEvent) => {
      const [start, end] = selection();
      const v = model.current;
      const collapsed = start === end;
      switch (e.inputType) {
        case "insertText":
        case "insertReplacementText":
        case "insertFromPaste":
        case "insertFromDrop":
        case "insertFromYank": {
          e.preventDefault();
          const text = (e.data ?? e.dataTransfer?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n");
          if (text) insert(text, e.inputType === "insertText");
          return;
        }
        case "insertParagraph":
        case "insertLineBreak":
          e.preventDefault();
          return insert("\n");
        case "deleteContentBackward": {
          e.preventDefault();
          if (!collapsed) return remove(start, end, start);
          const chip = v.slice(0, start).match(CHIP_BEFORE);
          const step = chip ? chip[0].length : v.codePointAt(start - 2)! > 0xffff ? 2 : 1;
          return remove(Math.max(0, start - step), start, start);
        }
        case "deleteContentForward": {
          e.preventDefault();
          if (!collapsed) return remove(start, end, start);
          const chip = v.slice(end).match(CHIP_AFTER);
          const step = chip ? chip[0].length : (v.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
          return remove(end, Math.min(v.length, end + step), end);
        }
        case "deleteWordBackward":
          e.preventDefault();
          return removeWord();
        case "deleteWordForward": {
          e.preventDefault();
          if (!collapsed) return remove(start, end, start);
          const m = v.slice(end).match(/^\s*(?:\{\{[A-Za-z_][\w.-]*\}\}|[\w'’]+|[^\w\s]+)?/)!;
          return remove(end, end + m[0].length, end);
        }
        case "deleteSoftLineBackward":
        case "deleteHardLineBackward": {
          e.preventDefault();
          if (!collapsed) return remove(start, end, start);
          const from = v.lastIndexOf("\n", start - 1) + 1;
          return remove(from === start ? Math.max(0, start - 1) : from, start, start);
        }
        case "deleteSoftLineForward":
        case "deleteHardLineForward": {
          e.preventDefault();
          if (!collapsed) return remove(start, end, start);
          const to = v.indexOf("\n", end);
          return remove(end, to < 0 ? v.length : to === end ? end + 1 : to, end);
        }
        case "deleteByCut":
        case "deleteByDrag":
        case "deleteContent":
          e.preventDefault();
          return remove(start, end, start);
        case "historyUndo":
          e.preventDefault();
          return undo();
        case "historyRedo":
          e.preventDefault();
          return redo();
        case "insertCompositionText":
          return;
        default:
          e.preventDefault();
      }
    };
    // Composition (IME) edits the DOM itself; read it back once it settles.
    const onInput = (e: Event) => {
      if (isComposing(e as InputEvent)) return;
      const text = serialize(root);
      if (text === model.current) return;
      const caret = selection()[0];
      commit(text, caret, true, caret);
    };
    const onCompositionEnd = () => onInput(new InputEvent("input"));
    const onCopy = (e: ClipboardEvent) => {
      const [start, end] = selection();
      if (start === end) return;
      e.preventDefault();
      e.clipboardData?.setData("text/plain", model.current.slice(start, end));
      if (e.type === "cut") remove(start, end, start);
    };
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n");
      if (text) insert(text);
    };
    const onSelection = () => {
      if (document.activeElement === root) refreshSuggest();
    };
    root.addEventListener("beforeinput", onBeforeInput);
    root.addEventListener("input", onInput);
    root.addEventListener("compositionend", onCompositionEnd);
    root.addEventListener("copy", onCopy);
    root.addEventListener("cut", onCopy);
    root.addEventListener("paste", onPaste);
    document.addEventListener("selectionchange", onSelection);
    return () => {
      root.removeEventListener("beforeinput", onBeforeInput);
      root.removeEventListener("input", onInput);
      root.removeEventListener("compositionend", onCompositionEnd);
      root.removeEventListener("copy", onCopy);
      root.removeEventListener("cut", onCopy);
      root.removeEventListener("paste", onPaste);
      document.removeEventListener("selectionchange", onSelection);
    };
    // The handlers read everything through refs, so they bind once.
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || isComposing(e)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (readOnly) {
      if (mod && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        onSubmit?.();
      }
      return;
    }
    if (suggest && !mod) {
      const n = suggest.items.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const active = (suggest.active + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        return setSuggest({ ...suggest, active });
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        return choose(suggest.items[suggest.active].name);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismissed.current = suggest.from;
        return setSuggest(null);
      }
    }
    if (e.key === "Backspace" && e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      return removeWord();
    }
    if (mod && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      return onSubmit?.();
    }
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      return e.shiftKey ? redo() : undo();
    }
    if (e.ctrlKey && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
    }
  };

  const open = suggest !== null;
  return (
    <>
      <div
        ref={ref}
        className={cx(styles.editable, className)}
        contentEditable={!readOnly}
        role="textbox"
        aria-multiline="true"
        aria-readonly={readOnly || undefined}
        aria-label={label}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${suggest.active}` : undefined}
        tabIndex={0}
        spellCheck={false}
        data-placeholder={placeholder}
        onKeyDown={handleKeyDown}
        onBlur={() => setSuggest(null)}
        onClick={(e) => {
          const chip = (e.target as Element).closest?.("[data-var]");
          if (chip instanceof HTMLElement && chip.dataset.var) onChipClick?.(chip.dataset.var);
        }}
        {...rest}
      />
      {open &&
        createPortal(
          <div {...portal} className={cx(styles.layer, styles.suggest)} style={{ ...portal.style, top: suggest.y, left: suggest.x }}>
            <ul id={listId} role="listbox" aria-label="Variables" className={styles.suggestList}>
              {suggest.items.map(({ name, add }, i) => (
                <li
                  key={add ? `+${name}` : name}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === suggest.active}
                  className={styles.suggestOption}
                  data-tone={add ? undefined : toneOf(name)}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => i !== suggest.active && setSuggest({ ...suggest, active: i })}
                  onClick={() => choose(name)}
                >
                  {add ? <Plus className={styles.suggestIcon} /> : <span className={styles.suggestDot} aria-hidden="true" />}
                  <span className={styles.suggestName}>
                    {add ? (
                      <>
                        Add <span className={styles.suggestNew}>{name}</span>
                      </>
                    ) : (
                      name
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>,
          document.body,
        )}
    </>
  );
}
