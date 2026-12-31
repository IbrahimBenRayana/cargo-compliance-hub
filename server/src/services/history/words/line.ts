import type { HistoryLine as Line } from '../read.js';

/** As it reaches the screen: with the time as text. */
export type HistoryLine = Omit<Line, 'at'> & { at: string };
