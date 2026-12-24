// Google Gemini API client for Smart import (timetable + syllabus).
// The user brings their own API key (Settings → Smart import). It is kept in
// its own localStorage entry — NOT in the app data — so it never ends up in
// an exported backup. Requests go straight from the phone to Google.
//
// REST shape (checked against @google/genai 3.6.1): base
// https://generativelanguage.googleapis.com/v1beta, key in the
// `x-goog-api-key` header, files as `inlineData: { mimeType, data }`, JSON
// output via generationConfig.responseMimeType + responseJsonSchema.

import { blobToBase64 } from './nativeFiles'

const BASE = 'https://generativelanguage.googleapis.com/v1beta'
const KEY_STORE = 'at.gemini.key.v1'
const MODEL_STORE = 'at.gemini.model.v1'

/** Alias that always points at Google's newest Flash model (fast, free tier). */
export const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest'

/** Inline uploads must fit in one request (~20 MB after base64, which adds a third). */
export const MAX_SMART_FILE_BYTES = 14 * 1024 * 1024

export const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/apikey'

// ---------- settings ----------

export function getGeminiKey(): string {
  try {
    return localStorage.getItem(KEY_STORE)?.trim() ?? ''
  } catch {
    return ''
  }
}

/** Fired on `window` when the key or model changed: the background email check needs them too. */
export const GEMINI_CHANGED_EVENT = 'at-gemini-changed'
const changed = () => { try { window.dispatchEvent(new Event(GEMINI_CHANGED_EVENT)) } catch { /* no window */ } }

export function setGeminiKey(key: string): void {
  try {
    const k = key.trim()
    if (k) localStorage.setItem(KEY_STORE, k)
    else localStorage.removeItem(KEY_STORE)
  } catch {
    /* storage unavailable */
  }
  changed()
}

export function getGeminiModel(): string {
  try {
    return localStorage.getItem(MODEL_STORE)?.trim() || DEFAULT_GEMINI_MODEL
  } catch {
    return DEFAULT_GEMINI_MODEL
  }
}

export function setGeminiModel(model: string): void {
  try {
    if (model.trim()) localStorage.setItem(MODEL_STORE, model.trim())
    else localStorage.removeItem(MODEL_STORE)
  } catch {
    /* storage unavailable */
  }
  changed()
}

export function hasGeminiKey(): boolean {
  return getGeminiKey().length > 0
}

/** Show only the start and end of a key ("AIza…3fQk"). */
export function maskKey(key: string): string {
  return key.length <= 10 ? '••••' : `${key.slice(0, 4)}…${key.slice(-4)}`
}

// ---------- errors ----------

export class GeminiError extends Error {
  /** Server-side trouble (overloaded / internal error) — worth retrying. */
  retryable = false
}

interface GoogleErrorBody {
  error?: { code?: number; message?: string; status?: string; details?: { reason?: string }[] }
}

/** Turn Google's error replies into something a student can act on. */
export function friendlyError(status: number, body: GoogleErrorBody | null): GeminiError {
  const msg = body?.error?.message ?? ''
  const reason = body?.error?.details?.map((d) => d.reason ?? '').join(' ') ?? ''
  if (/API_KEY_INVALID|API key not valid|API key expired/i.test(`${msg} ${reason}`) || status === 401) {
    return new GeminiError('Your Gemini API key isn’t valid. Check it in Settings → Smart import (AI).')
  }
  if (status === 429) {
    return new GeminiError('Gemini’s free limit was reached for now. Wait a minute and try again.')
  }
  if (status === 403) {
    return new GeminiError(`Google refused the request${msg ? `: ${msg}` : ''}. Check that the key is from Google AI Studio.`)
  }
  if (status === 404) {
    return new GeminiError('That Gemini model isn’t available for your key. Pick another model in Settings → Smart import (AI).')
  }
  if (status === 413 || /too large|payload/i.test(msg)) {
    return new GeminiError('The file is too large for Smart import. Try a smaller PDF or a photo of the page.')
  }
  if (status >= 500) {
    const e = new GeminiError(
      `Gemini is busy right now (Google said: ${msg || `error ${status}`}). Try again in a few minutes, or pick another model in Settings → Smart import (AI).`,
    )
    e.retryable = true
    return e
  }
  return new GeminiError(msg ? `Gemini error: ${msg}` : `Gemini error (${status}).`)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function call(path: string, key: string, init: RequestInit = {}, timeoutMs = 60_000): Promise<unknown> {
  if (!key) throw new GeminiError('Add your Gemini API key in Settings → Smart import (AI) first.')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res: Response
  try {
    res = await fetch(`${BASE}/${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    })
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw new GeminiError('Gemini took too long to answer. Try again.')
    throw new GeminiError('Couldn’t reach Google. Check your internet connection.')
  } finally {
    clearTimeout(timer)
  }
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    /* empty or non-JSON body */
  }
  if (!res.ok) throw friendlyError(res.status, body as GoogleErrorBody | null)
  return body
}

// ---------- models ----------

export interface GeminiModel {
  /** id without the "models/" prefix, e.g. "gemini-flash-latest" */
  id: string
  displayName: string
}

/** Models this key can use to read documents (text generation only). */
export async function listGeminiModels(key: string): Promise<GeminiModel[]> {
  const body = (await call('models?pageSize=1000', key, { method: 'GET' })) as {
    models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[]
  }
  const out: GeminiModel[] = []
  for (const m of body?.models ?? []) {
    const id = (m.name ?? '').replace(/^models\//, '')
    if (!id.startsWith('gemini')) continue
    if (!(m.supportedGenerationMethods ?? []).includes('generateContent')) continue
    // skip models made for other jobs (speech, images, live audio, embeddings…)
    if (/embedding|tts|audio|image|live|robotics|banana|veo|imagen|computer-use/i.test(id)) continue
    out.push({ id, displayName: m.displayName || id })
  }
  // newest-looking "latest"/flash first
  const rank = (id: string) => (id === DEFAULT_GEMINI_MODEL ? 0 : /latest/.test(id) ? 1 : /flash/.test(id) ? 2 : 3)
  return out.sort((a, b) => rank(a.id) - rank(b.id) || b.id.localeCompare(a.id))
}

// ---------- reading a file ----------

interface GenerateResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[]
  promptFeedback?: { blockReason?: string }
}

/** Send one file + instructions and get JSON back that matches `schema`. */
export type Part = { text: string } | { inlineData: { mimeType: string; data: string } }

/** One generateContent call that must come back as JSON matching `schema`. */
async function generateJson<T>(parts: Part[], schema: Record<string, unknown>, opts: { key?: string; model?: string; what: string }): Promise<T> {
  const key = opts.key ?? getGeminiKey()
  const model = opts.model ?? getGeminiModel()
  if (!key) throw new GeminiError('Add your Gemini API key in Settings → Smart import (AI) first.')
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
      temperature: 0,
    },
  }
  // Google often answers 503 "model overloaded" / 500 at busy times. Retry
  // with growing waits, then try other Flash models before giving up (it
  // used to fail on the first busy answer).
  const payload = JSON.stringify(body)
  const tryModel = async (m: string): Promise<GenerateResponse> => {
    let last: unknown
    for (const wait of [0, 2_000, 6_000]) {
      if (wait) await sleep(wait)
      try {
        return (await call(`models/${encodeURIComponent(m)}:generateContent`, key, { method: 'POST', body: payload }, 180_000)) as GenerateResponse
      } catch (err) {
        last = err
        if (!(err instanceof GeminiError && err.retryable)) throw err
      }
    }
    throw last
  }
  let res: GenerateResponse
  try {
    res = await tryModel(model)
  } catch (err) {
    if (!(err instanceof GeminiError && err.retryable)) throw err
    let alt: string[] = []
    try {
      alt = (await listGeminiModels(key)).map((x) => x.id).filter((id) => id !== model && /flash/.test(id)).slice(0, 2)
    } catch {
      /* can't list — give up with the original error */
    }
    let done: GenerateResponse | null = null
    for (const m of alt) {
      try {
        done = await tryModel(m)
        break
      } catch (e2) {
        if (!(e2 instanceof GeminiError && e2.retryable)) throw e2
      }
    }
    if (!done) throw err
    res = done
  }
  if (res?.promptFeedback?.blockReason) {
    throw new GeminiError(`Gemini refused to read this ${opts.what}.`)
  }
  const cand = res?.candidates?.[0]
  const text = (cand?.content?.parts ?? [])
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
  if (cand?.finishReason === 'MAX_TOKENS') {
    throw new GeminiError(
      opts.what === 'file'
        ? 'The document was too long to read in one go. Upload one subject (or fewer pages) at a time.'
        : `The ${opts.what} was too long to read in one go.`,
    )
  }
  if (!text.trim()) throw new GeminiError(`Gemini returned nothing for this ${opts.what}. Try again.`)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new GeminiError('Gemini’s answer couldn’t be read. Try again.')
  }
}

/** Send several texts and files + instructions and get JSON back that matches `schema`. */
export function readPartsAsJson<T>(parts: Part[], prompt: string, schema: Record<string, unknown>, what = 'text'): Promise<T> {
  return generateJson<T>([{ text: prompt }, ...parts], schema, { what })
}

/** Send plain text + instructions and get JSON back that matches `schema`. */
export function readTextAsJson<T>(opts: {
  text: string
  prompt: string
  schema: Record<string, unknown>
  key?: string
  model?: string
}): Promise<T> {
  return generateJson<T>([{ text: opts.prompt }, { text: opts.text }], opts.schema, { key: opts.key, model: opts.model, what: 'text' })
}

/** Send one file + instructions and get JSON back that matches `schema`. */
export async function readFileAsJson<T>(opts: {
  file: Blob
  mimeType: string
  prompt: string
  /** JSON Schema (the subset Gemini supports) describing the answer. */
  schema: Record<string, unknown>
  key?: string
  model?: string
}): Promise<T> {
  if (!(opts.key ?? getGeminiKey())) throw new GeminiError('Add your Gemini API key in Settings → Smart import (AI) first.')
  if (opts.file.size > MAX_SMART_FILE_BYTES) {
    throw new GeminiError(`The file is over ${Math.round(MAX_SMART_FILE_BYTES / 1024 / 1024)} MB — too big for Smart import.`)
  }
  return generateJson<T>(
    [{ inlineData: { mimeType: opts.mimeType, data: await blobToBase64(opts.file) } }, { text: opts.prompt }],
    opts.schema,
    { key: opts.key, model: opts.model, what: 'file' },
  )
}
