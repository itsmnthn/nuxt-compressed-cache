import type { Storage } from 'unstorage'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { H3 } from 'nitro/h3'
import { createStorage, prefixStorage } from 'unstorage'
import fsDriver from 'unstorage/drivers/fs'
import fsLiteDriver from 'unstorage/drivers/fs-lite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineCompressedCache, expireCompressedCache, pruneCompressedCache, removeCompressedCache } from '#src/runtime/compressed-cache'

let root: Storage
vi.mock('nitro/kv', () => ({
  useKV: (base = '') => base
    ? prefixStorage(root, base)
    : root,
}))
vi.mock('nitro/app', () => ({
  serverFetch: async () => new Response(null, { status: 204 }),
}))

describe.each([
  {
    name: 'fs',
    driver: fsDriver,
    mount: 'cache',
    prefix: 'compressed-cache',
    directory: 'compressed-cache',
  },
  {
    name: 'fs-lite',
    driver: fsLiteDriver,
    mount: 'cache',
    prefix: 'compressed-cache',
    directory: 'compressed-cache',
  },
  {
    name: 'fs mounted above the cache, nested prefix',
    driver: fsDriver,
    mount: '',
    prefix: 'site:pages',
    directory: 'cache/site/pages',
  },
])('entries on $name', ({ driver, mount, prefix, directory }) => {
  let base: string
  let pages: string
  let app: H3

  async function get(path: string) {
    return (await app.fetch(new Request(`http://localhost${path}`, {
      headers: { 'accept-encoding': 'br' },
    }))).headers.get('x-cache')
  }

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'compressed-cache-'))
    pages = join(base, directory)
    root = createStorage()
    if (mount) {
      root.mount(mount, driver({ base }))
    }
    else {
      root = createStorage({
        driver: driver({ base }),
      })
    }
    app = new H3({ silent: true })
    app.use(defineCompressedCache({
      prefix,
      rule: () => ({
        maxAge: 60,
        allowQuery: ['page'],
      }),
    }))
    app.get('/**', (event) => {
      event.res.headers.set('content-type', 'text/html')
      return `<h1>${event.url.pathname}</h1>`
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(base, { recursive: true, force: true })
  })

  it('prunes expired entries with their directories and keeps the rest, without listing the whole mount', async () => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now - 100_000)
    await get('/old')
    await get('/mixed')
    vi.spyOn(Date, 'now').mockReturnValue(now)
    await get('/mixed?page=2')
    await get('/fresh')
    const getKeys = vi.spyOn(root.getMount('cache').driver, 'getKeys')

    expect(await pruneCompressedCache({
      prefix,
      rule: () => ({ maxAge: 60 }),
    })).toBe(2)
    expect(await readdir(pages)).toHaveLength(2)
    expect(await get('/fresh')).toBe('HIT')
    expect(await get('/mixed?page=2')).toBe('HIT')
    expect(await get('/mixed')).toBe('MISS')
    expect(getKeys).not.toHaveBeenCalled()
  })

  it('prunes entries a killed process left without a readable meta', async () => {
    await mkdir(join(pages, 'a/default'), { recursive: true })
    await writeFile(join(pages, 'a/default/br'), 'partial')
    await mkdir(join(pages, 'b/default'), { recursive: true })
    await writeFile(join(pages, 'b/default/meta'), '{"path":"/b","sta')
    await get('/fresh')

    expect(await pruneCompressedCache({
      prefix,
      rule: () => ({ maxAge: 60 }),
    })).toBe(2)
    expect(await readdir(pages)).toHaveLength(1)
  })

  it('expires and removes by path and by path prefix', async () => {
    await get('/blog/a')
    await get('/blog/a?page=2')
    await get('/blog/a/_payload.json')
    await get('/blog/b')
    await get('/docs')

    expect(await expireCompressedCache({ prefix, path: '/blog/a' })).toBe(3)
    expect(await get('/blog/a')).toBe('STALE')
    expect(await get('/blog/b')).toBe('HIT')
    expect(await removeCompressedCache({ prefix, path: '/blog/a' })).toBe(3)
    expect(await removeCompressedCache({ prefix, pathPrefix: '/blog/' })).toBe(1)
    expect(await get('/docs')).toBe('HIT')
    expect(await removeCompressedCache({ prefix, path: '/missing' })).toBe(0)
  })

  it('pauses between batches, unless `batchSize` is 0', async () => {
    for (let index = 0; index < 5; index++) {
      await get(`/${index}`)
    }
    async function duration(batch: { batchSize?: number, batchDelay?: number }) {
      const start = performance.now()
      expect(await pruneCompressedCache({ prefix, olderThan: 3600, ...batch })).toBe(0)
      return performance.now() - start
    }

    // 5 entries in batches of 2 pause twice
    expect(await duration({ batchSize: 2, batchDelay: 200 })).toBeGreaterThan(380)
    expect(await duration({ batchSize: 0, batchDelay: 200 })).toBeLessThan(200)
  })

  it('has nothing to prune before anything is stored', async () => {
    expect(existsSync(pages)).toBe(false)
    expect(await pruneCompressedCache({ prefix, olderThan: 0 })).toBe(0)
  })
})
