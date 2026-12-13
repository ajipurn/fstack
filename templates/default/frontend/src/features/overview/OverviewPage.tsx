import { ButtonLink } from "pui/button";
import { MetricExplorer } from "pui/metric-explorer";
import { useMemo } from "react";
import { Link } from "react-router";
import { useCalls, useUsage } from "../../lib/hooks";
import { ChartSkeleton, PageHeader, Panel, SectionHeader } from "../../ui";
import { JobsSection } from "../jobs/JobsSection";
import { CallsTable } from "../usage/CallsTable";
import { endDateOf, RANGES, requestMetrics, SERIES_DAYS } from "../usage/metrics";
import { lastDays, toDayRange } from "../usage/usage";

export function OverviewPage() {
  // The longest window and the one before it, in whole UTC days up to today.
  const usage = useUsage(toDayRange(lastDays(SERIES_DAYS)));
  const calls = useCalls({ limit: 6 });
  const days = usage.data?.by_day;
  const metrics = useMemo(() => (days?.length ? requestMetrics(days, ["spend", "requests", "errors", "latency"]) : undefined), [days]);
  return (
    <>
      <PageHeader
        title="Overview"
        description="Spend and requests at a glance, from the trans_llm_calls log, and any background jobs with how far each got."
        actions={
          <ButtonLink size="sm" href="/playground" variant="primary">
            Open the Playground
          </ButtonLink>
        }
      />
      {metrics && days ? (
        <MetricExplorer
          title="Requests"
          subtitle="From the request log, by UTC day"
          metrics={metrics}
          endDate={endDateOf(days)}
          ranges={RANGES}
          defaultRange="30d"
        />
      ) : (
        <ChartSkeleton head height="12rem" />
      )}

      <section className="mt-6">
        <SectionHeader
          title="Latest requests"
          actions={
            <Link to="/usage" className="text-xs text-muted transition-colors hover:text-ink">
              View all →
            </Link>
          }
        />
        <Panel>
          <CallsTable calls={calls.data?.items} loading={calls.isPending} compact />
        </Panel>
      </section>

      <JobsSection />
    </>
  );
}
