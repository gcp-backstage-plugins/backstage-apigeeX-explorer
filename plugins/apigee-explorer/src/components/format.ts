/** Dates in UTC, as the API gives them: two readers see the same text. */
export const day = (instant: string) => instant.slice(0, 10);

export const minute = (instant: string) =>
  `${instant.slice(0, 10)} ${instant.slice(11, 16)} UTC`;
