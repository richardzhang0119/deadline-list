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

export interface Reminder {
  task: ReminderTask
  /** How long before the due time this reminder is for, in minutes. */
  leadMinutes: number
  /** Unique per task, reminder, and due time, so moving a task's deadline reminds again. */
  key: string
  /** This reminder's key and those of every earlier one it replaces, to record as sent. */
  coveredKeys: string[]
  title: string
  body: string
}

/** Used when an account has not chosen its own: a day and 2 hours before. */
export const DEFAULT_LEAD_MINUTES = [24 * 60, 2 * 60]

/** Part of each reminder's key; the original two keep their first names so none repeat. */
function leadName(leadMinutes: number): string {
  if (leadMinutes === 24 * 60) return 'day'
  if (leadMinutes === 2 * 60) return 'hours'
  return `${leadMinutes}m`
}

/** "in 30 minutes", "in 6 hours", "tomorrow", "in 3 days", "in 1 week". */
function describeLead(leadMinutes: number): string {
  if (leadMinutes === 24 * 60) return 'tomorrow'
  const [amount, unit] =
    leadMinutes % (7 * 24 * 60) === 0
      ? [leadMinutes / (7 * 24 * 60), 'week']
      : leadMinutes % (24 * 60) === 0
        ? [leadMinutes / (24 * 60), 'day']
        : leadMinutes % 60 === 0
          ? [leadMinutes / 60, 'hour']
          : [leadMinutes, 'minute']
  return `in ${amount} ${unit}${amount === 1 ? '' : 's'}`
}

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

function describe(task: ReminderTask, leadMinutes: number, timeZone: string, due: number) {
  const when = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(due)
  return {
    title: `${task.title} is due ${describeLead(leadMinutes)}`,
    body: task.course === '' ? `Due ${when}` : `${task.course} · Due ${when}`,
  }
}

/**
 * The reminders to send now: for each open task whose reminder time has passed but whose due
 * time has not, and that was not reminded already. When several are due at once (such as a
 * task added an hour before its deadline), only the closest to the deadline is sent, and it
 * stands in for the earlier ones.
 */
export function remindersDue(
  tasks: ReminderTask[],
  alreadySent: Set<string>,
  now: number,
  timeZone: string,
  leadMinutes: number[] = DEFAULT_LEAD_MINUTES,
): Reminder[] {
  const closestFirst = [...new Set(leadMinutes)].sort((first, second) => first - second)
  const reminders: Reminder[] = []
  for (const task of tasks) {
    if (task.done) continue
    const due = dueMoment(task, timeZone)
    if (now >= due) continue
    const keyFor = (lead: number) =>
      `${task.id}:${leadName(lead)}:${task.dueDate}T${task.dueTime ?? ''}`
    const passed = closestFirst.filter((lead) => now >= due - lead * 60_000)
    const closest = passed[0]
    if (closest === undefined || alreadySent.has(keyFor(closest))) continue
    reminders.push({
      task,
      leadMinutes: closest,
      key: keyFor(closest),
      coveredKeys: passed.map(keyFor),
      ...describe(task, closest, timeZone, due),
    })
  }
  return reminders
}
