// Sends To-do List reminders. Runs about once an hour on GitHub Actions (see reminders.yml).
//
// For every account, it reads the tasks and the devices that turned reminders on, works out
// which reminders are due (reminderTimes.ts), sends each one to every device, and records what
// it sent so nothing is sent twice. Secrets come from environment variables, never from code:
//   FIREBASE_SERVICE_ACCOUNT  the Firebase service account key, as JSON
//   VAPID_PUBLIC_KEY          the app's public push key (also in src/reminderConfig.ts)
//   VAPID_PRIVATE_KEY         its private half

import { cert, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { sendNotification, setVapidDetails } from 'web-push'
import { DEFAULT_LEAD_MINUTES, dueMoment, remindersDue } from './reminderTimes.ts'
import type { ReminderTask } from './reminderTimes.ts'

interface Device {
  endpoint: string
  keys: { p256dh: string; auth: string }
  timeZone: string
  addedAt: string
}

/** How long to remember a sent reminder; long after any reminder could be sent again. */
const KEEP_SENT_DAYS = 14

function requireEnv(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '') throw new Error(`Missing the ${name} secret.`)
  return value
}

const app = initializeApp({ credential: cert(JSON.parse(requireEnv('FIREBASE_SERVICE_ACCOUNT'))) })
const database = getFirestore(app)
setVapidDetails(
  'https://richardzhang0119.github.io/deadline-list/',
  requireEnv('VAPID_PUBLIC_KEY'),
  requireEnv('VAPID_PRIVATE_KEY'),
)

/** One account's list, such as its tasks or devices; the app stores each as { items: [...] }. */
async function readList<Item>(uid: string, listName: string): Promise<Item[]> {
  const snapshot = await database.doc(`users/${uid}/lists/${listName}`).get()
  const items: unknown = snapshot.data()?.items
  return Array.isArray(items) ? (items as Item[]) : []
}

async function remindAccount(uid: string, now: number): Promise<number> {
  const devices = await readList<Device>(uid, 'devices')
  const tasks = await readList<ReminderTask>(uid, 'tasks')
  const openTasks = tasks.filter((task) => !task.done)
  // Counts only, to explain a quiet run without logging anyone's tasks.
  console.log(`Account: ${devices.length} devices, ${openTasks.length} open tasks.`)
  if (devices.length === 0) return 0
  // The job's own record of what it sent; the app never reads it, and only this job writes it.
  const sentRef = database.doc(`users/${uid}/reminderJob/sent`)
  const sentEntries: Record<string, number> = (await sentRef.get()).data()?.entries ?? {}

  // Due times are read in the time zone of the device that turned reminders on most recently.
  const timeZone = [...devices].sort((a, b) => b.addedAt.localeCompare(a.addedAt))[0].timeZone
  // The reminder times chosen on the Account page, saved as a one-item list.
  const [settings] = await readList<{ leadMinutes?: unknown }>(uid, 'reminderSettings')
  const chosen = Array.isArray(settings?.leadMinutes)
    ? settings.leadMinutes.filter((lead): lead is number => Number.isInteger(lead) && lead > 0)
    : DEFAULT_LEAD_MINUTES
  const reminders = remindersDue(tasks, new Set(Object.keys(sentEntries)), now, timeZone, chosen)
  const withinDay = openTasks.filter((task) => {
    const due = dueMoment(task, timeZone)
    return due > now && due - now <= 24 * 60 * 60 * 1000
  }).length
  console.log(
    `  time zone ${timeZone}; ${withinDay} due within a day; ${Object.keys(sentEntries).length} already sent.`,
  )

  const goneDevices = new Set<string>()
  for (const reminder of reminders) {
    const payload = JSON.stringify({
      title: reminder.title,
      body: reminder.body,
      tag: reminder.key,
    })
    for (const device of devices) {
      try {
        await sendNotification({ endpoint: device.endpoint, keys: device.keys }, payload)
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode
        // 404 or 410: the device turned reminders off or was reset, so stop sending to it.
        if (status === 404 || status === 410) goneDevices.add(device.endpoint)
        else console.error(`Could not send to a device of ${uid}: status ${status ?? 'unknown'}`)
      }
    }
    for (const key of reminder.coveredKeys) sentEntries[key] = now
  }

  const oldest = now - KEEP_SENT_DAYS * 24 * 60 * 60 * 1000
  const keptEntries = Object.fromEntries(
    Object.entries(sentEntries).filter(([, sentAt]) => sentAt >= oldest),
  )
  await sentRef.set({ entries: keptEntries })
  if (goneDevices.size > 0) {
    const remaining = devices.filter((device) => !goneDevices.has(device.endpoint))
    await database.doc(`users/${uid}/lists/devices`).set({ items: remaining })
  }
  return reminders.length
}

const now = Date.now()
const accounts = await database.collection('users').listDocuments()
let sent = 0
for (const account of accounts) sent += await remindAccount(account.id, now)
// Counts only: never log titles or other personal details.
console.log(`Checked ${accounts.length} accounts and sent ${sent} reminders.`)
