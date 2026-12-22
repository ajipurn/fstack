"use client";

import { type ComponentPropsWithRef, useImperativeHandle } from "react";
import * as Tab from "@radix-ui/react-tabs";
import { useScrollStrip } from "../lib/scroll-strip";
import type { ControlSize } from "../lib/field";
import "../lib/pui-foundation.css";
import control from "../lib/control.module.css";
import s from "./tabs.module.css";

export type TabsProps = ComponentPropsWithRef<typeof Tab.Root> & { size?: ControlSize };
export function Tabs({ size = "md", className, ...props }: TabsProps) {
  return <Tab.Root data-slot="tabs" {...props} className={[control[size], s.root, className].filter(Boolean).join(" ")} />;
}

export function TabsList({ ref, className, ...props }: ComponentPropsWithRef<typeof Tab.List>) {
  const list = useScrollStrip();
  useImperativeHandle(ref, () => list.current!, []);
  return <Tab.List data-slot="tabs-list" {...props} ref={list} className={[s.list, className].filter(Boolean).join(" ")} />;
}

export function TabsTrigger({ className, ...props }: ComponentPropsWithRef<typeof Tab.Trigger>) {
  return <Tab.Trigger data-slot="tab" {...props} className={[s.tab, className].filter(Boolean).join(" ")} />;
}

export function TabsContent({ className, ...props }: ComponentPropsWithRef<typeof Tab.Content>) {
  return <Tab.Content data-slot="tab-panel" {...props} className={[s.panel, control.focus, className].filter(Boolean).join(" ")} />;
}
