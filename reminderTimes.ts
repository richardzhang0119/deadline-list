// Decides which reminders are due. Kept free of Firebase and push code so it can be tested alone.

/** A task as stored in the app (only the fields reminders need). */
export interface ReminderTask {
  id: string
  title: string
  course: string
  /** YYYY-MM-DD in the user's own time zone. */
  dueDate: string
  /** HH:MM; missing means 11:59 PM, as in the app. */
  dueTime?: string
  done: boolean
}

export type ReminderKind = 'day' | 'hours'

export interface Reminder {
  task: ReminderTask
  kind: ReminderKind
  /** Unique per task, reminder, and due time, so moving a task's deadline reminds again. */
  key: string
  title: string
  body: string
}

const HOUR = 60 * 60 * 1000
/** How long before the due time each reminder goes out. */
const LEAD_TIME: Record<ReminderKind, number> = { day: 24 * HOUR, hours: 2 * HOUR }

/** Minutes a time zone is ahead of UTC at a moment, such as -360 for Chicago in winter. */
function zoneOffsetMinutes(moment: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(moment)
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  const asUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'))
  return Math.round((asUtc - moment) / 60_000)
}

/** The moment a wall-clock date and time happens in a time zone, in milliseconds since 1970. */
export function dueMoment(task: ReminderTask, timeZone: string): number {
  const [year, month, day] = task.dueDate.split('-').map(Number)
  const [hour, minute] = (task.dueTime ?? '23:59').split(':').map(Number)
  const wallClock = Date.UTC(year, month - 1, day, hour, minute)
  // Guess with the offset at that wall-clock time, then correct once for daylight-saving edges.
  const guess = wallClock - zoneOffsetMinutes(wallClock, timeZone) * 60_000
  return wallClock - zoneOffsetMinutes(guess, timeZone) * 60_000
}

function describe(task: ReminderTask, kind: ReminderKind, timeZone: string, due: number) {
  const when = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(due)
  return {
    title: `${task.title} is due ${kind === 'day' ? 'tomorrow' : 'in 2 hours'}`,
    body: task.course === '' ? `Due ${when}` : `${task.course} · Due ${when}`,
  }
}

/**
 * The reminders to send now: for each open task whose reminder time has passed but whose due
 * time has not, and that was not reminded already. When both are due at once (a task added
 * less than 2 hours before its deadline), only the 2-hour one is sent.
 */
export function remindersDue(
  tasks: ReminderTask[],
  alreadySent: Set<string>,
  now: number,
  timeZone: string,
): Reminder[] {
  const reminders: Reminder[] = []
  for (const task of tasks) {
    if (task.done) continue
    const due = dueMoment(task, timeZone)
    if (now >= due) continue
    const keyFor = (kind: ReminderKind) =>
      `${task.id}:${kind}:${task.dueDate}T${task.dueTime ?? ''}`
    const ready = (['hours', 'day'] as const).filter(
      (kind) => now >= due - LEAD_TIME[kind] && !alreadySent.has(keyFor(kind)),
    )
    if (ready.length === 0) continue
    const kind = ready[0]
    reminders.push({ task, kind, key: keyFor(kind), ...describe(task, kind, timeZone, due) })
  }
  return reminders
}

/** All the keys that a sent reminder covers, so the earlier one is not sent after the later. */
export function keysCovered(reminder: Reminder): string[] {
  if (reminder.kind === 'day') return [reminder.key]
  return [reminder.key, reminder.key.replace(':hours:', ':day:')]
}
