import { Layers, LayoutCells, ScalesUnbalanced } from "@gravity-ui/icons";
import { createElement } from "react";
import type { Module } from "../../app/modules";

/**
 * Integration: final key action marks and competency ratings computed from several
 * assessment instruments. Under Configure: the instruments (and where ratings come from), each
 * level's weights, and the rating lookup. Its results show on the narratives' participants
 * board and each participant's page, so it adds no tab of its own. It loads with the shell,
 * so the pages stay behind `lazy`.
 */
export default {
  configure: [
    {
      to: "instruments",
      label: "Instruments",
      icon: createElement(Layers),
      lazy: async () => ({ Component: (await import("./InstrumentsPage")).InstrumentsPage }),
    },
    {
      to: "weights",
      label: "Weights",
      icon: createElement(ScalesUnbalanced),
      lazy: async () => ({ Component: (await import("./WeightsPage")).WeightsPage }),
    },
    {
      to: "rating-lookup",
      label: "Rating lookup",
      icon: createElement(LayoutCells),
      lazy: async () => ({ Component: (await import("./LookupPage")).LookupPage }),
    },
  ],
} satisfies Module;
