// What can go on the company calendar besides leave, travel and public holidays.
// `away`: the person is not at their desk (shown as such on the team board).
export const EVENT_KINDS = {
  meeting:    { label: "Meeting",                    away: false },
  training:   { label: "Training / course",          away: true  },
  exhibition: { label: "Exhibition / company event", away: true  },
  outstation: { label: "Outstation / customer visit", away: true },
  wfh:        { label: "Work from home",             away: true  },
  other:      { label: "Other",                      away: false },
} as const;
export type EventKind = keyof typeof EVENT_KINDS;
export const EVENT_KIND_KEYS = Object.keys(EVENT_KINDS) as EventKind[];
export const isEventKind = (v: string): v is EventKind => v in EVENT_KINDS;
