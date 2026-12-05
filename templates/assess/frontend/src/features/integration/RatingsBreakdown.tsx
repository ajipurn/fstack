import { Layers } from "@gravity-ui/icons";
import { ago } from "../../lib/format";
import { Card, Chip, cn, Empty, Panel, Skeleton } from "../../ui";
import { Facts, MarkDot, Problems } from "../narratives/parts";
import { useBreakdown } from "./hooks";
import { colours, COLOUR_MARK, COLOUR_TONE, keyActionNote, REASON_LABEL, resultText, signed, STATUS_LABEL, STATUS_TONE } from "./labels";
import type { Breakdown, CompetencyBreakdown, Contribution, InstrumentBrief, KeyActionBreakdown } from "./types";
import { percent, share } from "./weights";

/**
 * A participant's ratings as integration computed them: per competency its colours and
 * rating, per key action each instrument's result, its share of the score, the score, the
 * mark and what it still waits for.
 */
export function RatingsBreakdown({ participantId }: { participantId: string }) {
  const query = useBreakdown(participantId);
  if (query.isPending) return <Skeleton className="h-96" />;
  if (query.isError) return <Problems error={query.error} title="Can't read the ratings" />;
  const data = query.data;
  if (!data.status) {
    return (
      <Card>
        <Empty icon={<Layers />} title="No instrument results yet">
          Import instrument results on the participants board: this shows what integration computes from them.
        </Empty>
      </Card>
    );
  }
  return (
    <div className="space-y-4">
      <Summary data={data} />
      <Panel>
        <div className="table-wrap">
          <table className="table" aria-label="Ratings breakdown">
            <thead>
              <tr>
                <th scope="col">Key action</th>
                {data.instruments.map((instrument) => (
                  <th key={instrument.code} scope="col" title={instrument.name}>
                    <span className="mono">{instrument.code}</span>
                    {!instrument.required && <span className="font-normal text-faint"> optional</span>}
                  </th>
                ))}
                <th scope="col" className="num">
                  Score
                </th>
                <th scope="col">Mark</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.competencies.flatMap((competency) => [
                <CompetencyRow key={competency.code} competency={competency} span={data.instruments.length + 4} />,
                ...competency.key_actions.map((action) => (
                  <KeyActionRow key={`${competency.code}:${action.code}`} action={action} competency={competency.code} instruments={data.instruments} />
                )),
              ])}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}

function Summary({ data }: { data: Breakdown }) {
  const status = data.status!;
  return (
    <Card className="space-y-3 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={STATUS_TONE[status]} outline={status === "pending"}>
          {STATUS_LABEL[status]}
        </Chip>
        <span className="text-sm text-ink-2">
          {status === "final"
            ? "Every key action is scored from all its instruments."
            : status === "provisional"
              ? "Rated, but an optional instrument's result is missing somewhere: its weight went to the others."
              : "Not every competency has a rating yet."}
        </span>
      </div>
      {data.rating_source === "import" && (
        <p className="text-xs text-muted">Ratings come from imported workbooks: these are computed to look at, not used in the narrative.</p>
      )}
      {data.reasons.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-warn-ink">
          {data.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      <Facts
        className="text-xs"
        items={[
          ["Rule", `${data.rule ?? "—"}${data.computed_at ? ` · computed ${ago(data.computed_at)}` : ""}`],
          ["Scoring", `a colour is ±${data.colour_value} points; within ±${data.neutral_band} is yellow`],
        ]}
      />
    </Card>
  );
}

function CompetencyRow({ competency, span }: { competency: CompetencyBreakdown; span: number }) {
  const status = competency.status;
  return (
    <tr data-competency={competency.code}>
      <td colSpan={span} className="h-auto bg-surface-2 py-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="font-semibold text-ink">
            {competency.name} <span className="mono text-xs font-normal text-muted">{competency.code}</span>
          </span>
          <Colours competency={competency} />
          {competency.rating !== null && (
            <Chip tone="accent">
              {competency.rating_label ?? "Rating"} ({competency.rating})
            </Chip>
          )}
          {status && (
            <Chip tone={STATUS_TONE[status]} outline={status === "pending"}>
              {STATUS_LABEL[status]}
            </Chip>
          )}
          {competency.reason && <span className="text-xs text-warn-ink">{competency.reason}</span>}
        </div>
      </td>
    </tr>
  );
}

const DOT = { red: "bg-danger", yellow: "bg-warn", green: "bg-ok" } as const;

function Colours({ competency }: { competency: CompetencyBreakdown }) {
  return (
    <span role="img" aria-label={colours(competency)} className="inline-flex items-center gap-2 text-xs text-ink-2 tabular-nums">
      {(["red", "yellow", "green"] as const).map((colour) => (
        <span key={colour} className={cn("inline-flex items-center gap-1", !competency[colour] && "text-faint")}>
          <span className={cn("size-2 rounded-full", DOT[colour])} aria-hidden="true" />
          {competency[colour]}
        </span>
      ))}
    </span>
  );
}

const FROM: Record<NonNullable<KeyActionBreakdown["weights_from"]>, (competency: string) => string> = {
  default: () => "default weights",
  competency: (competency) => `${competency}'s weights`,
  key_action: () => "its own weights",
};

function KeyActionRow({ action, competency, instruments }: { action: KeyActionBreakdown; competency: string; instruments: InstrumentBrief[] }) {
  const entries = new Map(action.contributions.map((entry) => [entry.instrument, entry]));
  const note = keyActionNote(action);
  const mark = action.colour ? COLOUR_MARK[action.colour] : null;
  return (
    <tr>
      <td className="min-w-[12rem]">
        <div className="text-ink">{action.name}</div>
        <div className="text-2xs text-muted">
          <span className="mono">{action.code}</span>
          {action.weights_from && ` · ${FROM[action.weights_from](competency)}`}
        </div>
      </td>
      {instruments.map((instrument) => (
        <td key={instrument.code} className="align-top">
          <ContributionCell entry={entries.get(instrument.code)} />
        </td>
      ))}
      <td className="num text-ink tabular-nums">{action.score === null ? <span className="text-faint">—</span> : signed(action.score)}</td>
      <td>
        {mark ? (
          <span className="inline-flex items-center gap-1.5">
            <MarkDot mark={mark} />
            <span className="mono text-ink-2">{mark}</span>
          </span>
        ) : (
          <span className="text-faint">—</span>
        )}
      </td>
      <td className="min-w-[10rem]">
        {action.status ? (
          <Chip tone={STATUS_TONE[action.status]} outline={action.status === "pending"}>
            {STATUS_LABEL[action.status]}
          </Chip>
        ) : (
          <span className="text-faint">—</span>
        )}
        {note && <div className="mt-1 max-w-[18rem] text-xs text-muted">{note}</div>}
      </td>
    </tr>
  );
}

/** One instrument's part in a key action: its result, the share of the score it got, why none. */
function ContributionCell({ entry }: { entry: Contribution | undefined }) {
  if (!entry) {
    return (
      <span className="text-xs text-faint" title="Weighted 0% for this key action: it doesn't assess it.">
        —
      </span>
    );
  }
  const text = resultText(entry);
  const tone = entry.reason ? (entry.required ? "warn" : "neutral") : entry.colour ? COLOUR_TONE[entry.colour] : "neutral";
  return (
    <div className="min-w-[5.5rem] space-y-0.5">
      {entry.kind === "score" && !entry.reason ? (
        <span className="mono text-sm text-ink">{text}</span>
      ) : (
        <Chip tone={tone} outline={!!entry.reason}>
          {entry.reason ? REASON_LABEL[entry.reason] : text}
        </Chip>
      )}
      <div className="text-2xs text-muted tabular-nums">
        {entry.used !== null ? (
          `${share(entry.used)} of the score`
        ) : (
          <span className="text-faint">weight {percent(entry.weight)}</span>
        )}
      </div>
      {entry.note && (
        <div className="max-w-[12rem] truncate text-2xs text-ink-2" title={entry.note}>
          “{entry.note}”
        </div>
      )}
    </div>
  );
}
