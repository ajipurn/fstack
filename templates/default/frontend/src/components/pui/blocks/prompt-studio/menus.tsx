import { groupIndex } from "../../lib/keyboard";
import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { Button } from "../../button/button";
import { ArrowUpFromLine, CompareArrows, FileOpen, Trash } from "./icons";
import type { PromptVersion } from "./model";
import { SMOOTH, useSprings } from "./motion";
import { relativeDate } from "./prompt-math";
import { Swap } from "./parts";
import styles from "./prompt-studio.module.css";

/** Up and down move between radio rows and select them; focus follows. */
function rowKeys<T>(e: KeyboardEvent<HTMLElement>, items: T[], index: number, select: (item: T) => void) {
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") return;
  const next = groupIndex(e, index, items.length, true);
  if (next < 0) return;
  e.preventDefault();
  select(items[next]);
  const rows = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
  rows?.[next]?.focus();
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("");

export function VersionMenu({
  versions,
  openId,
  productionId,
  pickId,
  canUndo,
  now,
  reduced,
  listRef,
  onPick,
  onOpen,
  onCompare,
  onPromote,
  onUndo,
  onDiscard,
}: {
  versions: PromptVersion[];
  openId: string;
  productionId: string | null;
  pickId: string;
  canUndo: boolean;
  now: number;
  reduced: boolean;
  listRef: RefObject<HTMLDivElement | null>;
  onPick: (id: string) => void;
  onOpen: () => void;
  onCompare: () => void;
  /** Absent when the app does not promote from here. */
  onPromote?: () => void;
  onUndo: () => void;
  /** Discards the open draft; absent when the open version is published. */
  onDiscard?: () => void;
}) {
  const pickIndex = Math.max(0, versions.findIndex((v) => v.id === pickId));
  const pick = versions[pickIndex];
  const production = versions.find((v) => v.id === productionId);
  const status = production ? (canUndo ? `${production.label} is in production` : `Production serves ${production.label}`) : "No version is in production";

  // The Production marker glides from its old row to the new one on the smooth spring.
  const marker = useRef<HTMLSpanElement>(null);
  const last = useRef<{ id: string | null; x: number; y: number } | null>(null);
  const glide = useSprings(2, SMOOTH, ([x, y]) => {
    if (marker.current) marker.current.style.transform = x || y ? `translate(${x}px, ${y}px)` : "";
  });
  useLayoutEffect(() => {
    const el = marker.current;
    if (!el) {
      last.current = null;
      return;
    }
    const [tx, ty] = glide.value;
    const r = el.getBoundingClientRect();
    const here = { id: productionId, x: r.left - tx, y: r.top - ty };
    const prev = last.current;
    last.current = here;
    if (!prev || prev.id === here.id || reduced) return;
    glide.set([prev.x - here.x + tx, prev.y - here.y + ty], false);
    glide.set([0, 0], true);
  }, [productionId, reduced]);

  return (
    <>
      <div ref={listRef} className={styles.versionList} role="radiogroup" aria-label="Pick a version to open, compare or promote">
        {versions.map((v, i) => (
          <button
            key={v.id}
            type="button"
            role="radio"
            aria-checked={i === pickIndex}
            tabIndex={i === pickIndex ? 0 : -1}
            className={styles.versionRow}
            data-on={i === pickIndex || undefined}
            onClick={() => onPick(v.id)}
            onKeyDown={(e) => rowKeys(e, versions, pickIndex, (x) => onPick(x.id))}
          >
            <span className={styles.avatar} role="img" aria-label={v.author.name}>
              {v.author.avatar ? <img alt="" src={v.author.avatar} decoding="async" /> : initials(v.author.name)}
            </span>
            <span className={styles.versionText}>
              <span className={styles.versionMessage}>{v.message}</span>
              <span className={styles.versionMeta}>
                <span className={styles.versionMetaText}>
                  <span className={styles.versionLabel}>{v.label}</span> · {v.author.name} · {relativeDate(v.createdAt, now)}
                </span>
                <span className={styles.versionSlot}>
                  {v.status === "draft" && <span className={styles.draftMarker}>Draft</span>}
                  {v.id === productionId && (
                    <span ref={marker} className={styles.prodMarker}>
                      <span className={styles.liveDot} aria-hidden="true" />
                      Production
                    </span>
                  )}
                </span>
              </span>
            </span>
          </button>
        ))}
      </div>
      <div className={styles.menuActions}>
        <Button variant="ghost" size="sm" className={styles.menuAction} disabled={pick.id === openId} onClick={onOpen}>
          <FileOpen />
          Open {pick.label}
        </Button>
        <Button variant="ghost" size="sm" className={styles.menuAction} disabled={pick.id === openId} onClick={onCompare}>
          <CompareArrows />
          Compare with {pick.label}
        </Button>
        {onPromote && (
          <Button
            variant="ghost"
            size="sm"
            className={styles.menuAction}
            disabled={pick.id === productionId || pick.status === "draft"}
            onClick={onPromote}
          >
            <ArrowUpFromLine />
            Promote to production
          </Button>
        )}
        {onDiscard && (
          <Button variant="ghost-danger" size="sm" className={styles.menuAction} onClick={onDiscard}>
            <Trash />
            Discard draft
          </Button>
        )}
      </div>
      <div className={styles.menuStatus} role="status">
        <Swap value={status} reduced={reduced}>
          {status}
        </Swap>
        {canUndo && (
          <span className={styles.menuUndo}>
            <Button variant="secondary" size="xs" onClick={onUndo}>
              Undo
            </Button>
          </span>
        )}
      </div>
    </>
  );
}
