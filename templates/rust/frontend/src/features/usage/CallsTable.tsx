import { ChartColumn } from "@gravity-ui/icons";
import { useNavigate } from "react-router";
import { ago, dateTime, ms, tokens, usd } from "../../lib/format";
import type { Call } from "../../lib/types";
import { Chip, Empty, Skeleton } from "../../ui";

/** Provider requests, newest first. A row that belongs to a run opens it. */
export function CallsTable({ calls, loading }: { calls: Call[] | undefined; loading?: boolean }) {
  const navigate = useNavigate();
  if (loading && !calls) {
    return (
      <div className="space-y-2 p-4">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-7" />
        ))}
      </div>
    );
  }
  if (!calls?.length) {
    return (
      <Empty icon={<ChartColumn />} title="No calls yet">
        Ask the agent something: every model request lands here with tokens, cost and latency.
      </Empty>
    );
  }
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Model</th>
            <th>Provider</th>
            <th className="num">Tokens</th>
            <th className="num">Cost</th>
            <th className="num">Latency</th>
            <th className="num">When</th>
          </tr>
        </thead>
        <tbody>
          {calls.map((call) => (
            <tr
              key={call.id}
              data-clickable={call.run_id ? "" : undefined}
              onClick={call.run_id ? () => navigate(`/agent/runs/${call.run_id}`) : undefined}
            >
              <td className="max-w-[20rem]">
                <div className="flex items-center gap-2">
                  <span className={call.status === "ok" ? "dot text-ok" : "dot text-danger"} />
                  <span className="mono truncate text-xs text-ink">{call.model}</span>
                </div>
                {call.error && <div className="mt-0.5 truncate pl-4 text-xs text-danger-ink">{call.error}</div>}
              </td>
              <td className="text-ink-2">{call.provider}</td>
              <td
                className="num text-ink-2"
                title={`${tokens(call.input_tokens)} in (${tokens(call.cache_read_tokens)} cached) · ${tokens(call.output_tokens)} out`}
              >
                {tokens(call.input_tokens + call.output_tokens)}
              </td>
              <td className="num">
                {call.cost_usd === null ? (
                  call.status === "ok" ? <Chip tone="warn">unpriced</Chip> : <span className="text-muted">—</span>
                ) : (
                  usd(call.cost_usd, { precise: true })
                )}
              </td>
              <td className="num text-ink-2">{ms(call.latency_ms)}</td>
              <td className="num whitespace-nowrap text-muted" title={dateTime(call.created_at)}>
                {ago(call.created_at)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
