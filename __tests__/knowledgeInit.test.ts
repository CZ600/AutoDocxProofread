import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeLanceDB, initLanceDB, listRepositories } from '../src/main/lancedb'

const { open, load } = vi.hoisted(() => ({ open: vi.fn(), load: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => 'test' } }))
vi.mock('fs', () => ({ promises: { mkdir: vi.fn() } }))
vi.mock('sqlite', () => ({ open }))
vi.mock('sqlite3', () => ({ default: { Database: vi.fn() } }))
vi.mock('../src/main/sqliteVec', () => ({ loadVecExtension: load }))
vi.mock('../src/main/chat', () => ({ getEmbedding: vi.fn() }))
vi.mock('../src/main/logger', () => ({ writeLog: vi.fn() }))

function fakeConnection() {
  return { all: vi.fn().mockResolvedValue([]), close: vi.fn().mockResolvedValue(undefined) }
}

afterEach(async () => {
  await closeLanceDB()
  vi.resetAllMocks()
})

describe('知识库连接初始化 (#6)', () => {
  it('预加载和界面刷新共享连接，扩展就绪前不会查询列表', async () => {
    const db = fakeConnection()
    open.mockResolvedValue(db)
    let finish!: () => void
    const loading = new Promise<void>(resolve => {
      finish = resolve
    })
    load.mockReturnValue(loading)

    const startup = initLanceDB()
    const concurrent = initLanceDB()
    await vi.waitFor(() => expect(load).toHaveBeenCalled())
    const list = listRepositories()
    await new Promise<void>(resolve => setImmediate(resolve))
    const earlyReads = db.all.mock.calls.length
    finish()

    await Promise.all([startup, concurrent, list])
    expect(earlyReads).toBe(0)
    expect(open).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('加载失败关闭未就绪连接，下一次刷新重新加载扩展', async () => {
    const failed = fakeConnection()
    const retry = fakeConnection()
    retry.all.mockResolvedValue([
      { name: '_资料', sql: 'CREATE VIRTUAL TABLE "_资料" using  VEC0 (embedding float[8])' },
      { name: 'x USING vec0(', sql: 'CREATE VIRTUAL TABLE "x USING vec0(" USING fts5(content)' }
    ])
    open.mockResolvedValueOnce(failed).mockResolvedValueOnce(retry)
    load.mockRejectedValueOnce(new Error('vec0 unavailable'))

    await expect(initLanceDB()).rejects.toThrow('vec0 unavailable')
    expect(failed.close).toHaveBeenCalledTimes(1)
    await expect(listRepositories()).resolves.toEqual(['_资料'])
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('预读表结构失败时也会释放连接并允许重试', async () => {
    const failed = fakeConnection()
    failed.all.mockRejectedValueOnce(new Error('schema unavailable'))
    const retry = fakeConnection()
    open.mockResolvedValueOnce(failed).mockResolvedValueOnce(retry)

    await expect(initLanceDB()).rejects.toThrow('schema unavailable')
    expect(failed.close).toHaveBeenCalledTimes(1)
    await expect(initLanceDB()).resolves.toBe(retry)
  })

  it('关闭等待尚未完成的初始化，重开时不会复用旧连接', async () => {
    const first = fakeConnection()
    const next = fakeConnection()
    open.mockResolvedValueOnce(first).mockResolvedValueOnce(next)

    const startup = initLanceDB()
    const close = closeLanceDB()
    const reopen = initLanceDB()
    await Promise.all([startup, close])
    expect(first.close).toHaveBeenCalledTimes(1)
    await expect(reopen).resolves.toBe(next)
  })
})
