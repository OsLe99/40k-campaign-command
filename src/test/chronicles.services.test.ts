import { beforeEach, expect, it, vi } from 'vitest'
import { EMPTY_LORE, type LoreRow } from '../lib/chronicles'
import { deleteLore, loreCards, loreCoverUrl, removeLoreCover, retryLoreCleanup, saveLore, uploadLoreCover } from '../services/chronicles'

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), upload: vi.fn(), remove: vi.fn(), sign: vi.fn() }))
vi.mock('../lib/supabase', () => ({ db: () => ({ from: mocks.from, rpc: mocks.rpc, storage: { from: () => ({ upload: mocks.upload, remove: mocks.remove, createSignedUrl: mocks.sign }) } }) }))
const owner = '81000000-0000-0000-0000-000000000001'
const entry: LoreRow = {
  id: '85000000-0000-0000-0000-000000000001', army_id: '82000000-0000-0000-0000-000000000001', author_id: owner,
  title: 'Origins', subtitle: '', content: { type: 'doc', content: [{ type: 'paragraph' }] }, content_version: 1, category: 'Other',
  cover_image_path: null, campaign_id: null, associated_battle_id: null, visibility: 'Private', status: 'Draft',
  revision: 1, created_at: '2026-12-19T00:00:00Z', updated_at: '2026-12-19T00:00:00Z', published_at: null,
}
function response(data: unknown, error: unknown = null) {
  const chain = Object.assign(Promise.resolve({ data, error }), { select: vi.fn(), eq: vi.fn(), or: vi.fn(), order: vi.fn(), range: vi.fn(), single: vi.fn() })
  for (const method of ['select', 'eq', 'or', 'order', 'range', 'single'] as const) chain[method].mockReturnValue(chain)
  return chain
}
beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  mocks.upload.mockResolvedValue({ error: null })
  mocks.remove.mockResolvedValue({ error: null })
  mocks.from.mockImplementation(() => response([]))
})
it('saves through the guarded RPC with the current revision and canonical JSON', async () => {
  mocks.rpc.mockReturnValue(response(entry))
  await saveLore(entry.army_id, { title: 'Origins', subtitle: '', content: EMPTY_LORE, category: 'Other', visibility: 'Private', status: 'Draft', campaign_id: null, associated_battle_id: null }, entry)
  expect(mocks.rpc).toHaveBeenCalledWith('save_lore_entry', expect.objectContaining({ aid: entry.army_id, eid: entry.id, expected_revision: 1 }))
  expect(mocks.from).not.toHaveBeenCalled()
})
it('paginates metadata without downloading article bodies and escapes search syntax', async () => {
  const query = response([])
  mocks.from.mockReturnValue(query)
  await loreCards({ armyId: entry.army_id, page: 2, search: 'report"),status.eq.Draft', category: 'Other' })
  expect(query.select.mock.calls[0][0]).not.toMatch(/(^|,)content(,|$)/)
  expect(query.eq).toHaveBeenCalledWith('status', 'Published')
  expect(query.range).toHaveBeenCalledWith(24, 35)
  expect(query.or.mock.calls[0][0]).toContain('\\"')
})
it('validates covers before attempting uploads', async () => {
  await expect(uploadLoreCover(entry, owner, new File(['x'], 'bad.svg', { type: 'image/svg+xml' }))).rejects.toThrow('JPEG')
  expect(mocks.upload).not.toHaveBeenCalled()
})
it('uploads a cover and attaches only the stored object through a revision-checked RPC', async () => {
  mocks.rpc.mockImplementation((_name, args) => response({ ...entry, revision: 2, cover_image_path: args.path }))
  const result = await uploadLoreCover(entry, owner, new File(['png'], 'cover.png', { type: 'image/png' }))
  expect(result.entry.revision).toBe(2)
  expect(mocks.upload.mock.calls[0][0]).toMatch(new RegExp(`^${owner}/${entry.id}/[0-9a-f-]{36}\\.png$`))
  expect(mocks.rpc).toHaveBeenCalledWith('set_lore_cover', expect.objectContaining({ eid: entry.id, expected_revision: 1 }))
})
it('does not delete a cover after an ambiguous response if the server linked it successfully', async () => {
  mocks.rpc.mockImplementation((_name, args) => {
    mocks.from.mockReturnValue(response({ ...entry, revision: 2, cover_image_path: args.path }))
    return response(null, new Error('Lost response'))
  })
  const result = await uploadLoreCover(entry, owner, new File(['png'], 'cover.png', { type: 'image/png' }))
  expect(result.entry.revision).toBe(2)
  expect(mocks.remove).not.toHaveBeenCalled()
})
it('retains retryable cleanup after failed upload/rollback without losing the saved article', async () => {
  mocks.rpc.mockReturnValue(response(null, new Error('Stale revision')))
  mocks.from.mockReturnValueOnce(response(entry)).mockReturnValueOnce(response([]))
  mocks.remove.mockResolvedValueOnce({ error: new Error('Offline') })
  await expect(uploadLoreCover(entry, owner, new File(['png'], 'cover.png', { type: 'image/png' }))).rejects.toThrow('Article text is saved')
  const key = Object.keys(localStorage).find(key => key.startsWith('lore-cover-cleanup:'))!
  expect(JSON.parse(localStorage.getItem(key)!)).toHaveLength(1)
  mocks.from.mockReturnValue(response([]))
  mocks.rpc.mockReturnValue(response([]))
  await retryLoreCleanup(owner, entry.id)
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([])
})
it('recovers an unreferenced staged cover through the manifest even without a browser intent', async () => {
  const path = `${owner}/${entry.id}/86000000-0000-0000-0000-000000000001.png`
  mocks.rpc.mockReturnValue(response([{ path }]))
  mocks.from.mockReturnValue(response([]))
  await retryLoreCleanup(owner, entry.id)
  expect(mocks.remove).toHaveBeenCalledWith([path])
})
it('does not unlink metadata when Storage removal fails', async () => {
  mocks.remove.mockResolvedValue({ error: new Error('Storage unavailable') })
  await expect(removeLoreCover({ ...entry, cover_image_path: 'path' })).rejects.toThrow('Storage unavailable')
  expect(mocks.rpc).not.toHaveBeenCalled()
})
it('rejects a stale article delete before touching Storage', async () => {
  mocks.from.mockReturnValue(response({ ...entry, revision: 2 }))
  await expect(deleteLore(entry)).rejects.toThrow('Chronicle changed')
  expect(mocks.remove).not.toHaveBeenCalled()
})
it('uses the authorized manifest to delete staged files and leaves the article if cleanup fails', async () => {
  mocks.from.mockReturnValue(response(entry))
  mocks.rpc.mockReturnValue(response([{ path: 'owner/entry/cover.png' }]))
  mocks.remove.mockResolvedValue({ error: new Error('Offline') })
  await expect(deleteLore(entry)).rejects.toThrow('article was not deleted')
  expect(mocks.rpc).not.toHaveBeenCalledWith('delete_lore_entry', expect.anything())
})
it('deletes the article only after its cover manifest has been cleaned', async () => {
  mocks.from.mockReturnValue(response(entry))
  mocks.rpc.mockReturnValueOnce(response([{ path: 'owner/entry/cover.png' }])).mockReturnValueOnce(response(null))
  await deleteLore(entry)
  expect(mocks.remove).toHaveBeenCalledWith(['owner/entry/cover.png'])
  expect(mocks.rpc).toHaveBeenLastCalledWith('delete_lore_entry', { eid: entry.id, expected_revision: 1 })
})
it('signs private covers for sixty seconds and surfaces access failures', async () => {
  mocks.sign.mockResolvedValueOnce({ data: { signedUrl: 'https://storage.example/signed' }, error: null })
  expect(await loreCoverUrl('path')).toBe('https://storage.example/signed')
  expect(mocks.sign).toHaveBeenCalledWith('path', 60)
  mocks.sign.mockResolvedValueOnce({ data: null, error: new Error('Denied') })
  await expect(loreCoverUrl('path')).rejects.toThrow('Denied')
})
