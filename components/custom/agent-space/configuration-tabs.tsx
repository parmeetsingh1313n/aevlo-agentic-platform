"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  CalendarClock,
  History,
  Settings2,
  SlidersHorizontal,
  Wrench,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GeneralConfigTab } from "./general-config-tab";
import { ScheduleTab } from "./schedule-tab";
import { SettingsTab } from "./settings-tab";
import { ToolsTab } from "./tools-tab";
import { HistoryTab } from "./history-tab";

const sections = [
  { value: "general", label: "General", icon: SlidersHorizontal },
  { value: "tools", label: "Tools", icon: Wrench },
  { value: "schedule", label: "Schedule", icon: CalendarClock },
  { value: "history", label: "History", icon: History },
  { value: "settings", label: "Settings", icon: Settings2 },
];

export function ConfigurationTabs({
  active,
  pending = false,
  onToggle,
  prefix,
  agentId,
  children,
  browsers,
}: {
  active: boolean;
  pending?: boolean;
  onToggle: () => void;
  prefix: string;
  agentId?: string;
  children?: ReactNode;
  browsers?: ReactNode;
}) {
  const [section, setSection] = useState("general");
  useEffect(() => {
    const reveal = () => { if (window.location.hash === "#routines") setSection("schedule"); };
    reveal();
    window.addEventListener("hashchange", reveal);
    const edit = () => setSection("general");
    window.addEventListener("aevlo:config-invalid", edit);
    return () => {
      window.removeEventListener("hashchange", reveal);
      window.removeEventListener("aevlo:config-invalid", edit);
    };
  }, []);
  return (
    <Tabs value={section} onValueChange={(value) => { if (typeof value === "string") setSection(value); }} className="gap-0">
      <TabsList
        activateOnFocus
        aria-label="Agent configuration sections"
        className="grid h-14! w-full grid-cols-5 rounded-none bg-transparent p-0"
      >
        {sections.map(({ value, label, icon: Icon }) => (
          <TabsTrigger
            key={value}
            value={value}
            className="h-12 flex-col gap-1 rounded-lg px-1 text-[11px] shadow-none! data-active:bg-muted! data-active:text-foreground"
          >
            <Icon className="size-3.5" aria-hidden="true" />
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="general" className="pt-5">
        {children}
        <GeneralConfigTab prefix={prefix} />
        {browsers}
      </TabsContent>
      <TabsContent value="tools" className="pt-5">
        <ToolsTab prefix={prefix} agentId={agentId} />
      </TabsContent>
      <TabsContent value="schedule" className="pt-5">
        <ScheduleTab agentId={agentId} editDisabled={!active || pending} editDisabledReason={pending ? "Wait for the reply before editing a routine." : !active ? "Resume the conversation to edit a routine." : ""} />
      </TabsContent>
      <TabsContent value="settings" className="pt-5">
        <SettingsTab active={active} onToggle={onToggle} prefix={prefix} />
      </TabsContent>
      <TabsContent value="history" className="pt-5">
        <HistoryTab agentId={agentId} prefix={prefix} />
      </TabsContent>
    </Tabs>
  );
}
