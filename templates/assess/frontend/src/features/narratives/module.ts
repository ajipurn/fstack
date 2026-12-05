import { BookOpen, Persons, Sliders } from "@gravity-ui/icons";
import { createElement } from "react";
import type { Module } from "../../app/modules";

/**
 * Assessment narratives: the participants board and each participant's narrative, and under
 * Configure the competency library (with the output language) and the rating levels. It loads
 * with the shell, so the pages stay behind `lazy`.
 */
export default {
  routes: [
    { path: "participants", lazy: async () => ({ Component: (await import("./ParticipantsPage")).ParticipantsPage }) },
    { path: "participants/:id", lazy: async () => ({ Component: (await import("./NarrativePage")).NarrativePage }) },
  ],
  tabs: [{ to: "/participants", label: "Participants", icon: createElement(Persons), group: "Workspace" }],
  configure: [
    {
      to: "narrative-library",
      label: "Narrative library",
      icon: createElement(BookOpen),
      lazy: async () => ({ Component: (await import("./LibraryPage")).LibraryPage }),
    },
    {
      to: "rating-levels",
      label: "Rating levels",
      icon: createElement(Sliders),
      lazy: async () => ({ Component: (await import("./RatingLevelsPage")).RatingLevelsPage }),
    },
  ],
} satisfies Module;
