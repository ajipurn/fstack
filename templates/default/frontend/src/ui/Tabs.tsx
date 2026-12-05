import type { ReactNode } from "react";
import { Tab, TabList, TabPanel, Tabs as AriaTabs } from "react-aria-components";
import { cues } from "../lib/sound";
import { cn } from "./cn";

export type TabItem<V extends string = string> = { value: V; label: ReactNode; icon?: ReactNode; disabled?: boolean };

/**
 * In-page tabs: arrow keys move between them, and each is tied to the panel below it.
 * Horizontal tabs look like `Segmented` (same `size`, the actions beside them); vertical ones
 * like Configure's side navigation, with the panel to their right. `children` is the panel of
 * the tab picked.
 */
export function Tabs<V extends string>({
  value,
  onChange,
  tabs,
  orientation = "horizontal",
  size,
  actions,
  className,
  children,
  "aria-label": ariaLabel,
}: {
  value: V;
  onChange: (value: V) => void;
  tabs: TabItem<V>[];
  orientation?: "horizontal" | "vertical";
  size?: "sm";
  /** Beside horizontal tabs, at the far end. */
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
  "aria-label": string;
}) {
  const vertical = orientation === "vertical";
  return (
    <AriaTabs
      selectedKey={value}
      onSelectionChange={(key) => onChange(String(key) as V)}
      orientation={orientation}
      className={cn(vertical ? "grid grid-cols-1 gap-x-8 gap-y-4 md:grid-cols-[12rem_minmax(0,1fr)]" : "flex flex-col gap-4", className)}
    >
      <div className={cn("flex min-w-0 gap-2", vertical ? "flex-col md:self-start" : "flex-wrap items-center justify-between")}>
        <TabList
          aria-label={ariaLabel}
          className={vertical ? "subnav" : cn("segmented tabs-list", size === "sm" && "segmented-sm")}
        >
          {tabs.map((tab) => (
            <Tab
              key={tab.value}
              id={tab.value}
              isDisabled={tab.disabled}
              className={vertical ? "subnav-item" : "segmented-item"}
              {...cues.toggle}
            >
              {tab.icon}
              {tab.label}
            </Tab>
          ))}
        </TabList>
        {actions}
      </div>
      <TabPanel id={value} className="tab-panel min-w-0">
        {children}
      </TabPanel>
    </AriaTabs>
  );
}
