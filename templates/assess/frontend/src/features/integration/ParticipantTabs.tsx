import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Tabs } from "../../ui";
import { useInstruments } from "./hooks";
import { RatingsBreakdown } from "./RatingsBreakdown";

type Tab = "narrative" | "ratings";

/**
 * A participant's page with integration: "Narrative" (`children`) and "Ratings" (what
 * integration computed for them). Without instruments it is just `children`.
 */
export function ParticipantTabs({ participantId, children }: { participantId: string; children: ReactNode }) {
  const instruments = useInstruments();
  const [params, setParams] = useSearchParams();
  if (!instruments.data?.length) return <>{children}</>;
  const tab: Tab = params.get("tab") === "ratings" ? "ratings" : "narrative";
  return (
    <Tabs<Tab>
      aria-label="Participant"
      size="sm"
      value={tab}
      onChange={(value) => {
        const next = new URLSearchParams(params);
        if (value === "ratings") next.set("tab", value);
        else next.delete("tab");
        setParams(next, { replace: true });
      }}
      tabs={[
        { value: "narrative", label: "Narrative" },
        { value: "ratings", label: "Ratings" },
      ]}
    >
      {tab === "narrative" ? children : <RatingsBreakdown participantId={participantId} />}
    </Tabs>
  );
}
