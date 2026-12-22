import type { ReactNode } from "react";
import { CopyButton } from "./copy-button";
import { Counter } from "./counter";
import { DASH, formatMs, formatRate, formatTokens, formatUsd, type CostBreakdown } from "./model";
import styles from "./generation-stats.module.css";

/** A latency reading: a settled value, or a live count from an epoch origin. */
export interface Timing {
  value: number | null;
  clock: number | null;
}

interface BreakdownProps {
  ttft: Timing;
  generation: Timing;
  total: Timing;
  /** Settled or current widths of the two latency segments, in ms. */
  bar: { ttft: number; generation: number };
  costs: CostBreakdown;
  note?: ReactNode;
  copyText: string;
  onCopy: () => void;
}

const Num = ({ children }: { children: string }) => <span className={styles.num}>{children}</span>;
const usd = (v?: number) => (v == null ? DASH : formatUsd(v));

/** The opened breakdown: a decorative latency bar with its values beside it, then the token table with rates and cost. */
export function Breakdown({ ttft, generation, total, bar, costs, note, copyText, onCopy }: BreakdownProps) {
  const span = bar.ttft + bar.generation;
  const rates = costs.rows.some((r) => r.rate != null);
  const timing = (t: Timing) => <Counter className={styles.num} value={t.value} clock={t.clock} format={formatMs} />;
  return (
    <div className={styles.panel}>
      <section className={styles.latency} aria-label="Latency">
        <div className={styles.bar} aria-hidden="true">
          <span className={styles.segTtft} style={{ flexGrow: span ? bar.ttft / span : 0 }} />
          <span className={styles.segGen} style={{ flexGrow: span ? bar.generation / span : 0 }} />
        </div>
        <dl className={styles.legend}>
          <div className={styles.legendItem}>
            <dt>
              <span className={styles.swatchTtft} aria-hidden="true" />
              First token
            </dt>
            <dd>{timing(ttft)}</dd>
          </div>
          <div className={styles.legendItem}>
            <dt>
              <span className={styles.swatchGen} aria-hidden="true" />
              Generation
            </dt>
            <dd>{timing(generation)}</dd>
          </div>
          <div className={styles.legendItem}>
            <dt>Total</dt>
            <dd>{timing(total)}</dd>
          </div>
        </dl>
      </section>
      <table className={styles.table} data-rates={rates} data-cost={costs.totalCost != null}>
        <caption className={styles.srOnly}>Token usage and cost</caption>
        <thead>
          <tr>
            <th scope="col">Type</th>
            <th scope="col">Tokens</th>
            {rates && (
              <th scope="col" className={styles.rateCol}>
                Rate
              </th>
            )}
            <th scope="col">Cost</th>
          </tr>
        </thead>
        <tbody>
          {costs.rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{row.label}</th>
              <td>
                <Num>{formatTokens(row.tokens)}</Num>
              </td>
              {rates && <td className={styles.rateCol}>{row.rate == null ? DASH : formatRate(row.rate)}</td>}
              <td>
                <Num>{usd(row.cost)}</Num>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>
              <Num>{formatTokens(costs.totalTokens)}</Num>
            </td>
            {rates && <td className={styles.rateCol} />}
            <td>
              <Num>{usd(costs.totalCost)}</Num>
            </td>
          </tr>
        </tfoot>
      </table>
      <div className={styles.foot}>
        {note != null && <p className={styles.note}>{note}</p>}
        <CopyButton text={copyText} label="Copy stats as JSON" onCopy={onCopy} />
      </div>
    </div>
  );
}
