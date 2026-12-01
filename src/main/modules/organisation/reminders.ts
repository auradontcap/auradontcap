import type { AgendaEvent } from '../../../shared/types';


export function dueReminders(events: AgendaEvent[], now: number): AgendaEvent[] {
  return events.filter((e) => e.remindMin !== null && !e.notified && now >= e.start - e.remindMin * 60_000 && now < (e.end ?? e.start + 3_600_000));
}
