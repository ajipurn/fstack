import { createElement } from "react";
import type { Module } from "../../app/modules";
import { Microphone } from "../../ui/icons";
import "./audio.css";

/** Audio's page (recordings, their transcripts, and speech), its tab, and what opens it. */
export default {
  routes: [{ path: "audio", lazy: async () => ({ Component: (await import("./AudioPage")).AudioPage }) }],
  tabs: [{ to: "/audio", label: "Audio", icon: createElement(Microphone), group: "Workspace" }],
  access: { "/audio": ["audio.view"] },
} satisfies Module;
