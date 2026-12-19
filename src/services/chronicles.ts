import { db } from '../lib/supabase'
import { validateImage } from '../lib/utils'
import { validateLoreDocument, type LoreNode, type LoreRow } from '../lib/chronicles'
import type { Json } from '../types/database'
import { PAGE_SIZE, unwrap } from './api'

const joins = 'army:armies(name),author:profiles(display_name,username),campaign:campaigns(name),battle:battles(mission,battle_date,status)' as const
const columns = 'id,army_id,author_id,title,subtitle,category,cover_image_path,campaign_id,associated_battle_id,visibility,status,revision,content_version,created_at,updated_at,published_at' as const
export type LoreCard = Omit<LoreRow, 'content'> & {
  army: { name: string } | null
  author: { display_name: string; username: string } | null
  campaign: { name: string } | null
  battle: { mission: string; battle_date: string; status: string } | null
}
export type LoreEntry = LoreCard & Pick<LoreRow, 'content'>
export type LoreInput = { title: string; subtitle: string; content: LoreNode; category: string; campaign_id: string | null; associated_battle_id: string | null; visibility: string; status: 'Draft' | 'Published' }
export type LoreFilters = { armyId?: string; battleId?: string; page: number; drafts?: boolean; search?: string; category?: string; campaignId?: string; associationId?: string }
export async function loreCards(filters: LoreFilters): Promise<LoreCard[]> {
  let query = db().from('army_lore_entries').select(`${columns},${joins}`).eq('status', filters.drafts ? 'Draft' : 'Published')
  if (filters.armyId) query = query.eq('army_id', filters.armyId)
  if (filters.battleId) query = query.eq('associated_battle_id', filters.battleId)
  if (filters.category) query = query.eq('category', filters.category)
  if (filters.campaignId) query = query.eq('campaign_id', filters.campaignId)
  if (filters.associationId) query = query.eq('associated_battle_id', filters.associationId)
  if (filters.search?.trim()) {
    const pattern = JSON.stringify(`%${filters.search.trim().slice(0, 160).replace(/[%_\\]/g, '\\$&')}%`)
    query = query.or(`title.ilike.${pattern},subtitle.ilike.${pattern}`)
  }
  return unwrap(await query.order(filters.drafts ? 'updated_at' : 'published_at', { ascending: false }).order('id').range(filters.page * PAGE_SIZE, (filters.page + 1) * PAGE_SIZE - 1))
}
export async function loreEntry(id: string, armyId: string): Promise<LoreEntry> {
  return unwrap(await db().from('army_lore_entries').select(`*,${joins}`).eq('id', id).eq('army_id', armyId).single())
}
export async function loreFilterOptions(armyId: string, drafts: boolean) {
  const campaigns = new Map<string, string>()
  const battles = new Map<string, string>()
  for (let from = 0; ; from += 500) {
    const page = unwrap(await db().from('army_lore_entries').select('campaign_id,associated_battle_id,campaign:campaigns(name),battle:battles(mission)').eq('army_id', armyId).eq('status', drafts ? 'Draft' : 'Published').order('id').range(from, from + 499))
    for (const entry of page) {
      if (entry.campaign_id && entry.campaign) campaigns.set(entry.campaign_id, entry.campaign.name)
      if (entry.associated_battle_id && entry.battle) battles.set(entry.associated_battle_id, entry.battle.mission)
    }
    if (page.length < 500) return { campaigns: [...campaigns], battles: [...battles] }
  }
}
export async function loreCampaigns(armyId: string) {
  const result = []
  for (let from = 0; ; from += 500) {
    const page = unwrap(await db().rpc('lore_campaign_options', { aid: armyId }).range(from, from + 499))
    result.push(...page)
    if (page.length < 500) return result
  }
}
export async function loreBattles(armyId: string, campaignId: string, page: number) {
  return unwrap(await db().rpc('lore_battle_options', { aid: armyId, ...(campaignId ? { campaign_filter: campaignId } : {}), page_offset: page * 25 }))
}
export async function saveLore(armyId: string, input: LoreInput, previous?: LoreRow): Promise<LoreRow> {
  validateLoreDocument(input.content)
  return unwrap(await db().rpc('save_lore_entry', { aid: armyId, data: input as unknown as Json, ...(previous ? { eid: previous.id, expected_revision: previous.revision } : {}) }))
}
const bucket = () => db().storage.from('chronicle-covers')
type Cleanup = { path: string; entryId: string }
const pathPattern = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}[.](jpg|png|webp)$/
const key = (userId: string) => `lore-cover-cleanup:${import.meta.env.VITE_SUPABASE_URL}:${userId}`
function pending(userId: string): Cleanup[] {
  const value: unknown = JSON.parse(localStorage.getItem(key(userId)) || '[]')
  if (!Array.isArray(value) || !value.every(item => item && typeof item.path === 'string' && pathPattern.test(item.path) && item.entryId === item.path.split('/')[1])) throw new Error('Invalid cover cleanup record. Keep browser storage and contact support.')
  return value
}
function remember(userId: string, item: Cleanup) {
  const items = pending(userId).filter(existing => existing.path !== item.path)
  localStorage.setItem(key(userId), JSON.stringify([...items, item]))
}
function forget(userId: string, path: string) {
  localStorage.setItem(key(userId), JSON.stringify(pending(userId).filter(item => item.path !== path)))
}
async function clean(userId: string, item: Cleanup) {
  const referenced = unwrap(await db().from('army_lore_entries').select('id').eq('cover_image_path', item.path))
  if (!referenced.length) {
    const { error } = await bucket().remove([item.path])
    if (error) throw error
  }
  forget(userId, item.path)
}
export async function retryLoreCleanup(userId: string, entryId: string) {
  let failed = false
  const candidates = new Map(pending(userId).filter(item => item.entryId === entryId).map(item => [item.path, item]))
  try {
    for (let from = 0; ; from += 500) {
      const page = unwrap(await db().rpc('lore_cover_paths', { eid: entryId }).range(from, from + 499))
      for (const item of page) candidates.set(item.path, { path: item.path, entryId })
      if (page.length < 500) break
    }
  } catch { failed = true }
  for (const item of candidates.values()) {
    try { await clean(userId, item) } catch { failed = true }
  }
  if (failed) throw new Error('Some cover files could not be cleaned up. Retry with the original account and keep browser storage.')
}
export function validateLoreCover(file: File) {
  validateImage(file)
  if (!file.size) throw new Error('The cover image is empty.')
}
export async function uploadLoreCover(entry: LoreRow, userId: string, file: File): Promise<{ entry: LoreRow; cleanupPending: boolean }> {
  validateLoreCover(file)
  const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type]
  const path = `${userId}/${entry.id}/${crypto.randomUUID()}.${extension}`
  const item = { path, entryId: entry.id }
  remember(userId, item)
  let saved: LoreRow
  try {
    const uploaded = await bucket().upload(path, file, { contentType: file.type, upsert: false })
    if (uploaded.error) throw uploaded.error
    saved = unwrap(await db().rpc('set_lore_cover', { eid: entry.id, expected_revision: entry.revision, path }))
  } catch (cause) {
    // Recover an ambiguous successful cover update before considering rollback.
    try {
      const current = unwrap(await db().from('army_lore_entries').select('*').eq('id', entry.id).single())
      if (current.cover_image_path === path) saved = current
      else { await clean(userId, item); throw cause }
    } catch {
      throw new Error('Article text is saved, but the cover did not finish. Reload the saved draft before retrying; use Retry cover cleanup if needed.', { cause })
    }
  }
  let cleanupPending = false
  try { forget(userId, path) } catch { cleanupPending = true }
  if (entry.cover_image_path && entry.cover_image_path !== path) {
    try {
      remember(userId, { entryId: entry.id, path: entry.cover_image_path })
      await clean(userId, { entryId: entry.id, path: entry.cover_image_path })
    } catch { cleanupPending = true }
  }
  return { entry: saved, cleanupPending }
}
export async function removeLoreCover(entry: LoreRow): Promise<LoreRow> {
  if (entry.cover_image_path) {
    const removed = await bucket().remove([entry.cover_image_path])
    if (removed.error) throw removed.error
  }
  return unwrap(await db().rpc('set_lore_cover', { eid: entry.id, expected_revision: entry.revision }))
}
export async function deleteLore(entry: LoreRow) {
  const current = unwrap(await db().from('army_lore_entries').select('*').eq('id', entry.id).single())
  if (current.revision !== entry.revision) throw new Error('Chronicle changed. Reload before deleting.')
  const paths: string[] = []
  for (let from = 0; ; from += 500) {
    const page = unwrap(await db().rpc('lore_cover_paths', { eid: entry.id }).range(from, from + 499))
    paths.push(...page.map(item => item.path))
    if (page.length < 500) break
  }
  for (let from = 0; from < paths.length; from += 100) {
    const removed = await bucket().remove(paths.slice(from, from + 100))
    if (removed.error) throw new Error('Cover cleanup failed. The article was not deleted; retry Delete to finish.', { cause: removed.error })
  }
  const result = await db().rpc('delete_lore_entry', { eid: entry.id, expected_revision: entry.revision })
  if (result.error) throw result.error
}
export async function loreCoverUrl(path: string) {
  const { data, error } = await bucket().createSignedUrl(path, 60)
  if (error) throw error
  return data.signedUrl
}
