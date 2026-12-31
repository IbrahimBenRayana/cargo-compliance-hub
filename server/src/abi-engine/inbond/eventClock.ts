const newYork = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: '2-digit', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

/**
 * WP20 event date (YYMMDD) and time (HHMMSS). The chapter names no zone for
 * them; CBP's own times are Eastern (QT, NS30), and the events CBP accepted
 * when it certified us were in New York time.
 */
export function eventClock(at: Date): { date: string; time: string } {
  const p = Object.fromEntries(newYork.formatToParts(at).map(({ type, value }) => [type, value]));
  return { date: `${p.year}${p.month}${p.day}`, time: `${p.hour}${p.minute}${p.second}` };
}
