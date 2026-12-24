// Bridge to the Android app's native Gmail sign-in (GmailAuthPlugin.java).
// On the phone, sign-in uses the Google account picker and Google Play
// Services hands out Gmail read-only tokens — no client ID, no redirect.

import { Capacitor, registerPlugin } from '@capacitor/core'
import type { AppSettings, DateStr } from '../data/model'
import { getGeminiKey, getGeminiModel } from './gemini'
import { EMAIL_SCHEMA, emailPrompt, type RawItem } from './smartDeadlines'
import { TASK_RE, type SubjectRef } from './deadlines'
import { HOLIDAY_RE } from './holidays'
import { AUTO_ADD_DEFAULT, EXCLUDE_PATTERN, collegeDomain, collegeSenderPattern, importantSubjectPattern } from './deadlineCategory'

interface GmailAuthPlugin {
  signingInfo(): Promise<{ packageName: string; sha1: string }>
  status(): Promise<{ connected: boolean; email: string | null }>
  signIn(): Promise<{ accessToken: string; email: string }>
  getToken(): Promise<{ accessToken: string; email: string }>
  clearToken(opts: { token: string }): Promise<void>
  signOut(): Promise<void>
}

const GmailAuth = registerPlugin<GmailAuthPlugin>('GmailAuth')

/** Native Gmail sign-in is used inside the Android app. */
export function useNativeGmail(): boolean {
  return Capacitor.getPlatform() === 'android'
}

let cached: { token: string; at: number } | null = null
const TOKEN_TTL_MS = 45 * 60 * 1000 // Google access tokens last ~1 h

function messageOf(err: unknown): string {
  return (err as { message?: string })?.message || 'Google sign-in failed.'
}

export async function nativeSignIn(): Promise<string> {
  try {
    const r = await GmailAuth.signIn()
    cached = { token: r.accessToken, at: Date.now() }
    return r.email
  } catch (err) {
    throw new Error(messageOf(err))
  }
}

export async function nativeToken(forceNew = false): Promise<string> {
  if (!forceNew && cached && Date.now() - cached.at < TOKEN_TTL_MS) return cached.token
  if (forceNew && cached) await GmailAuth.clearToken({ token: cached.token }).catch(() => {})
  try {
    const r = await GmailAuth.getToken()
    cached = { token: r.accessToken, at: Date.now() }
    return r.accessToken
  } catch (err) {
    cached = null
    throw new Error(messageOf(err))
  }
}

export async function nativeStatus(): Promise<{ connected: boolean; email: string | null }> {
  try {
    return await GmailAuth.status()
  } catch {
    return { connected: false, email: null }
  }
}

export async function nativeSignOut(): Promise<void> {
  cached = null
  await GmailAuth.signOut().catch(() => {})
}

export async function nativeSigningInfo(): Promise<{ packageName: string; sha1: string } | null> {
  try {
    return await GmailAuth.signingInfo()
  } catch {
    return null
  }
}

/** How the hourly check with the app closed is doing. */
export interface BackgroundStatus {
  /** last check that worked (ms), and whether the app or the background did it */
  okAt: number
  okBy: 'app' | 'background' | ''
  okText: string
  /** last background try, and what went wrong with it ('' = nothing) */
  tryAt: number
  problem: string
  /** false: Android's battery saving may delay the checks */
  unrestricted: boolean
  /** phone brand, lower case */
  maker: string
}

interface BackgroundPlugin {
  noteAppCheck(o: { ids: string[]; waiting: string[] }): Promise<void>
  backgroundStatus(): Promise<BackgroundStatus>
  allowBackground(): Promise<BackgroundStatus>
  openAppSettings(): Promise<BackgroundStatus>
  scheduleBackgroundCheck(o: { enabled: boolean; pattern: string; sender: string; exclude: string; holiday: string; task: string; dayTime: string; ai: string }): Promise<void>
  takeAdded(): Promise<{ items: string }>
  takeNotified(): Promise<{ ids: string[] }>
  pendingCount(): Promise<{ count: number }>
}
const GmailBg = registerPlugin<BackgroundPlugin>('GmailAuth')

/** Everything the background check needs to ask Gemini the same way the app does
 *  (GeminiReader.java); '' without a key. */
export function backgroundAi(settings: AppSettings, subjects: SubjectRef[]): string {
  const key = getGeminiKey()
  if (!key) return ''
  return JSON.stringify({
    key,
    model: getGeminiModel(),
    prompt: emailPrompt('{{TODAY}}', subjects),
    schema: EMAIL_SCHEMA,
    categories: settings.emailAutoAdd === false ? [] : settings.emailAutoAddCategories ?? AUTO_ADD_DEFAULT,
    attachments: settings.emailAttachments !== false,
  })
}

/** Android: keep the hourly background check of college email in step with Settings. */
export async function syncBackgroundEmailCheck(settings: AppSettings, subjects: SubjectRef[] = []): Promise<void> {
  if (!useNativeGmail()) return
  let st: { connected: boolean; email: string | null }
  try {
    st = await GmailAuth.status()
  } catch {
    return // couldn't ask right now — that must not switch the hourly check off
  }
  const enabled = st.connected && settings.emailBackgroundCheck !== false
  const sender = settings.emailCollegeOnly !== false ? collegeSenderPattern(collegeDomain(settings, st.email)) : ''
  const pattern = settings.emailAutoAdd === false ? '' : importantSubjectPattern(settings.emailAutoAddCategories ?? AUTO_ADD_DEFAULT)
  await GmailBg.scheduleBackgroundCheck({ enabled, pattern, sender, exclude: EXCLUDE_PATTERN, holiday: `(?i)${HOLIDAY_RE.source}`, task: `(?i)${TASK_RE.source}`, dayTime: settings.notificationTime ?? '18:00', ai: backgroundAi(settings, subjects) }).catch(() => {})
}

/** Tell the background check which emails the app just read, so it neither reports
 *  nor sends them to Gemini again. `waiting`: Gemini couldn't read these yet. */
export async function noteAppCheck(ids: string[], waiting: string[] = []): Promise<void> {
  if (!useNativeGmail()) return
  await GmailBg.noteAppCheck({ ids, waiting }).catch(() => {})
}

export async function backgroundStatus(): Promise<BackgroundStatus | null> {
  if (!useNativeGmail()) return null
  return GmailBg.backgroundStatus().catch(() => null)
}

/** Android's "let this app run in the background?" question. */
export async function allowBackground(): Promise<BackgroundStatus | null> {
  return GmailBg.allowBackground().catch(() => backgroundStatus())
}

/** This app's page in the phone's settings. */
export async function openAppSettings(): Promise<BackgroundStatus | null> {
  return GmailBg.openAppSettings().catch(() => backgroundStatus())
}

/** Email ids the background check already sent a notification about (cleared once read). */
export async function backgroundNotifiedIds(): Promise<string[]> {
  if (!useNativeGmail()) return []
  try {
    return (await GmailBg.takeNotified()).ids ?? []
  } catch {
    return []
  }
}

/** How many college emails the background check told you about that the app hasn't read yet. */
export async function backgroundPendingCount(): Promise<number> {
  if (!useNativeGmail()) return 0
  try {
    return (await GmailBg.pendingCount()).count ?? 0
  } catch {
    return 0
  }
}

export interface BackgroundAdded { messageId: string; title: string; dueDate: string; dueTime?: string; from: string; snippet: string }
/** An email Gemini read during the background check, with its answer. */
export interface BackgroundRead {
  ai: true
  messageId: string
  subject: string
  from: string
  /** day it was sent */
  date: DateStr
  snippet: string
  body: string
  /** a PDF or photo was read along */
  files?: boolean
  deadlines: RawItem[]
}
/** What the hourly background check found while the app was closed. */
export async function takeBackgroundAdded(): Promise<(BackgroundAdded | BackgroundRead)[]> {
  if (!useNativeGmail()) return []
  try {
    const r = await GmailBg.takeAdded()
    return JSON.parse(r.items || '[]') as (BackgroundAdded | BackgroundRead)[]
  } catch {
    return []
  }
}
