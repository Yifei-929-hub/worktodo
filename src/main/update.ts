import type { UpdateInfo } from '../shared/types'

/** 只查询本仓库最新的正式发布（不含预发布和草稿） */
export const UPDATE_URL = 'https://api.github.com/repos/Yifei-929-hub/worktodo/releases/latest'
export const RELEASE_PAGE = 'https://github.com/Yifei-929-hub/worktodo/releases/'
const TIMEOUT_MS = 10_000
const MAX_BYTES = 512 * 1024
const MAX_LINES = 12

type Version = [number, number, number]

export function parseVersion(text: unknown): Version | null {
  const m = typeof text === 'string' ? /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text.trim()) : null
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function isNewer(candidate: Version, current: Version): boolean {
  for (let i = 0; i < 3; i++) if (candidate[i] !== current[i]) return candidate[i] > current[i]
  return false
}

/** 去掉常见的 Markdown 标记，按纯文本显示。 */
function plain(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
}

/** 从发布信息中取出要提示的内容；不是更高的正式版本时为 null。 */
export function toUpdate(release: unknown, currentVersion: string): UpdateInfo | null {
  if (!release || typeof release !== 'object') return null
  const r = release as Record<string, unknown>
  if (r.draft === true || r.prerelease === true) return null
  const version = parseVersion(r.tag_name)
  const current = parseVersion(currentVersion)
  if (!version || !current || !isNewer(version, current)) return null
  const url = typeof r.html_url === 'string' ? r.html_url : ''
  if (!url.startsWith(RELEASE_PAGE)) return null
  const lines = plain(typeof r.body === 'string' ? r.body : '')
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l, i, all) => l !== '' || (i > 0 && all[i - 1] !== ''))
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  return {
    version: version.join('.'),
    title: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 100) : `WorkTodo ${version.join('.')}`,
    notes: lines.slice(0, MAX_LINES).map((l) => l.slice(0, 200)),
    more: lines.length > MAX_LINES,
    url
  }
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>

/** 查询最新发布；失败时抛出错误，由调用方决定是否提示。 */
export async function fetchLatest(fetcher: Fetcher, url: string, currentVersion: string): Promise<UpdateInfo | null> {
  const response = await fetcher(url, {
    headers: { 'User-Agent': `WorkTodo/${currentVersion}`, Accept: 'application/vnd.github+json' },
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
  // 限制大小，避免异常内容占用内存
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BYTES) {
      await reader.cancel()
      throw new Error('返回内容过大')
    }
    chunks.push(value)
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks))
  const data: unknown = JSON.parse(text)
  // 不是发布信息（如数组、null）时算检查失败，而不是“已是最新”
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('返回内容无效')
  return toUpdate(data, currentVersion)
}
