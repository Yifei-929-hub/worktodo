import { describe, expect, it } from 'vitest'
import { fetchLatest, isNewer, parseVersion, toUpdate, UPDATE_URL, type Fetcher } from '../../src/main/update'

const release = (patch: Record<string, unknown> = {}) => ({
  tag_name: 'v1.2.0',
  name: 'WorkTodo 1.2.0',
  body: '## 新功能\n\n- **重复待办**\n- 修复 `问题`',
  html_url: 'https://github.com/Yifei-929-hub/worktodo/releases/tag/v1.2.0',
  draft: false,
  prerelease: false,
  ...patch
})

describe('U1 版本比较', () => {
  it('识别版本号', () => {
    expect(parseVersion('v1.2.3')).toEqual([1, 2, 3])
    expect(parseVersion('1.10.0')).toEqual([1, 10, 0])
    for (const bad of ['v1.2', '1.2.3-beta', 'abc', '', null, 3]) expect(parseVersion(bad)).toBeNull()
  })
  it('只有更高版本算新', () => {
    expect(isNewer([1, 10, 0], [1, 9, 9])).toBe(true)
    expect(isNewer([2, 0, 0], [1, 99, 99])).toBe(true)
    expect(isNewer([1, 1, 0], [1, 1, 0])).toBe(false)
    expect(isNewer([1, 0, 9], [1, 1, 0])).toBe(false)
  })
  it('更高的正式发布才提示，内容按纯文本', () => {
    expect(toUpdate(release(), '1.1.0')).toEqual({
      version: '1.2.0',
      title: 'WorkTodo 1.2.0',
      notes: ['新功能', '', '- 重复待办', '- 修复 问题'],
      more: false,
      url: 'https://github.com/Yifei-929-hub/worktodo/releases/tag/v1.2.0'
    })
    for (const patch of [{ tag_name: 'v1.1.0' }, { tag_name: 'v1.0.9' }, { tag_name: 'latest' }, { prerelease: true }, { draft: true }]) {
      expect(toUpdate(release(patch), '1.1.0')).toBeNull()
    }
  })
  it('只接受本仓库发布页的地址', () => {
    for (const html_url of ['https://evil.example/releases/', 'https://github.com/other/worktodo/releases/x', 'javascript:alert(1)', 7]) {
      expect(toUpdate(release({ html_url }), '1.1.0')).toBeNull()
    }
  })
  it('说明超过 12 行时截断并标记，标题为空时用默认', () => {
    const body = Array.from({ length: 20 }, (_, i) => `第${i + 1}行`).join('\n')
    const u = toUpdate(release({ body, name: ' ' }), '1.1.0')!
    expect(u.notes).toHaveLength(12)
    expect(u.more).toBe(true)
    expect(u.title).toBe('WorkTodo 1.2.0')
    expect(toUpdate(release({ body: null }), '1.1.0')!.notes).toEqual([])
  })
  it('内容异常时为 null', () => {
    for (const bad of [null, 'x', 3, [], {}]) expect(toUpdate(bad, '1.1.0')).toBeNull()
  })
})

describe('U3 U5 请求', () => {
  const respond = (body: BodyInit | null, status = 200): Response => new Response(body, { status })
  it('只带版本号，不跟随跳转，不带凭据', async () => {
    let seen: [string, RequestInit] | null = null
    const fetcher: Fetcher = async (url, init) => {
      seen = [url, init]
      return respond(JSON.stringify(release()))
    }
    expect(await fetchLatest(fetcher, UPDATE_URL, '1.1.0')).toMatchObject({ version: '1.2.0' })
    const [url, init] = seen!
    expect(url).toBe(UPDATE_URL)
    expect(init.headers).toEqual({ 'User-Agent': 'WorkTodo/1.1.0', Accept: 'application/vnd.github+json' })
    expect(init.redirect).toBe('error')
    expect(init.credentials).toBe('omit')
    expect(init.body).toBeUndefined()
  })
  it('出错、不是 JSON、过大时抛出', async () => {
    await expect(fetchLatest(async () => respond('x', 500), UPDATE_URL, '1.1.0')).rejects.toThrow('HTTP 500')
    await expect(fetchLatest(async () => respond('<html>'), UPDATE_URL, '1.1.0')).rejects.toThrow()
    for (const body of ['null', '[]', '3', '"x"']) {
      await expect(fetchLatest(async () => respond(body), UPDATE_URL, '1.1.0'), body).rejects.toThrow('无效')
    }
    const big = '"' + 'x'.repeat(600 * 1024) + '"'
    await expect(fetchLatest(async () => respond(big), UPDATE_URL, '1.1.0')).rejects.toThrow('过大')
  })
})
