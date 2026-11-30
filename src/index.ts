/**
 * Provibe Signal for Cloudflare: logs AI bot requests without changing your site.
 * Self-contained on purpose (no dependencies), so it can be pasted into the Cloudflare dashboard.
 */
import { DEFAULT_TOKENS } from './bots'

export interface Env {
  SITE_KEY?: string
  SITE_SECRET?: string
  INGEST_URL?: string
  /** "true" also adds the visit tracking script to HTML pages. */
  INJECT_SCRIPT?: string
}

type Config = { key: string; secret: string; ingest: string; inject: boolean }

const SITE_KEY_RE = /^sk_[A-Za-z0-9_-]{22}$/
const TOKEN_RE = /^[a-z0-9._-]{4,64}$/
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])
const MAX_UA = 512
const MAX_PATH = 2048
const MAX_TOKENS = 200
const TIMEOUT_MS = 5_000
const REFRESH_MS = 24 * 60 * 60 * 1000
const RETRY_MS = 10 * 60 * 1000

// Per-isolate cache of the bot list.
let tokens: readonly string[] = DEFAULT_TOKENS
let refreshAt = 0

/** Returns null when not configured correctly: the Worker then only passes requests through. */
function readConfig(env: Env): Config | null {
  if (!env.SITE_SECRET || !SITE_KEY_RE.test(env.SITE_KEY ?? '')) return null
  try {
    const url = new URL(env.INGEST_URL ?? '')
    if (url.protocol !== 'https:' && !LOCAL_HOSTS.has(url.hostname)) return null
    return {
      key: env.SITE_KEY!,
      secret: env.SITE_SECRET,
      ingest: url.origin,
      inject: env.INJECT_SCRIPT === 'true',
    }
  } catch {
    return null
  }
}

async function refreshTokens(ingest: string): Promise<void> {
  try {
    const res = await fetch(`${ingest}/bots.json`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const { bots } = (await res.json()) as { bots?: unknown }
    const list = (Array.isArray(bots) ? bots : [])
      .slice(0, MAX_TOKENS)
      .map((b: { token?: unknown } | null) =>
        typeof b?.token === 'string' ? b.token.toLowerCase() : '',
      )
      .filter((t) => TOKEN_RE.test(t))
    // Union with the bundled list, so a bad response can never switch logging off.
    tokens = [...new Set([...DEFAULT_TOKENS, ...list])]
  } catch {
    refreshAt = Date.now() + RETRY_MS
  }
}

async function sign(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)))
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('')
}

type Hit = { ts: number; ua: string; ip: string; url: string; status: number }

async function sendHit(cfg: Config, hit: Hit): Promise<void> {
  try {
    const body = JSON.stringify({ events: [hit] })
    const ts = String(Math.floor(Date.now() / 1000))
    const res = await fetch(`${cfg.ingest}/b`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        'X-Signal-Site': cfg.key,
        'X-Signal-Timestamp': ts,
        'X-Signal-Signature': await sign(cfg.secret, `${ts}.${body}`),
        'X-Signal-Source': 'cloudflare',
      },
      body,
    })
    if (res.status !== 202) console.warn(`Provibe Signal: ingest answered ${res.status}`)
  } catch (error) {
    console.warn(
      'Provibe Signal: could not send bot hit',
      error instanceof Error ? error.message : error,
    )
  }
}

function canInject(request: Request, response: Response): boolean {
  return (
    request.method === 'GET' &&
    response.status === 200 &&
    (response.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html') &&
    !(response.headers.get('cache-control') ?? '').toLowerCase().includes('no-transform')
  )
}

function injectScript(response: Response, cfg: Config): Response {
  let present = false
  return new HTMLRewriter()
    .on('head script[data-site]', {
      element() {
        present = true
      },
    })
    .on('head', {
      element(head) {
        head.onEndTag((end) => {
          if (!present)
            end.before(`<script defer src="${cfg.ingest}/s.js" data-site="${cfg.key}"></script>`, {
              html: true,
            })
        })
      },
    })
    .transform(response)
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const ts = Date.now()
    const response = await fetch(request)
    // Everything below is best effort: the visitor gets the origin's response whatever happens.
    try {
      const cfg = readConfig(env)
      if (!cfg) return response
      if (ts >= refreshAt) {
        refreshAt = ts + REFRESH_MS
        ctx.waitUntil(refreshTokens(cfg.ingest))
      }
      const ua = request.headers.get('user-agent') ?? ''
      const lower = ua.toLowerCase()
      if (tokens.some((t) => lower.includes(t))) {
        ctx.waitUntil(
          sendHit(cfg, {
            ts,
            ua: ua.slice(0, MAX_UA),
            ip: (request.headers.get('cf-connecting-ip') ?? '').slice(0, 64),
            // Path only: query strings can hold tokens or emails.
            url: new URL(request.url).pathname.slice(0, MAX_PATH),
            status: response.status,
          }),
        )
        return response
      }
      return cfg.inject && canInject(request, response) ? injectScript(response, cfg) : response
    } catch (error) {
      console.warn('Provibe Signal:', error instanceof Error ? error.message : error)
      return response
    }
  },
}
