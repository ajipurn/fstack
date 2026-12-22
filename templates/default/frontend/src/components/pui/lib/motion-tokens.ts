const settle = (visualDuration: number) => ({ type: "spring", visualDuration, bounce: 0 } as const);

export const motionTokens = {
  duration: { instant: 0.09, fast: 0.13, standard: 0.18, considered: 0.28, exit: 0.12 },
  ease: {
    standard: [0.25, 0.1, 0.25, 1],
    inOut: [0.65, 0, 0.35, 1],
    enter: [0.23, 1, 0.32, 1],
    exit: [0.2, 0, 0.4, 1],
  },
  spring: {
    snappy: settle(0.16),
    morph: settle(0.22),
    smooth: settle(0.26),
    responsive: { type: "spring", stiffness: 625, damping: 50 },
    gentle: { type: "spring", stiffness: 256, damping: 32 },
  },
  stagger: { item: 0.03, line: 0.065, word: 0.032, char: 0.012 },
  blur: { subtle: 1.5, soft: 3, text: 6 },
} as const;
