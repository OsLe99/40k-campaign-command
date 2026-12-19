// @vitest-environment node
import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const pg = new PGlite()
let transactional = false
async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<{ rows: T[] }> {
  if (!transactional) return pg.query<T>(sql, params)
  await pg.exec('savepoint lore_test')
  try {
    const result = await pg.query<T>(sql, params)
    await pg.exec('release savepoint lore_test')
    return result
  } catch (error) {
    await pg.exec('rollback to savepoint lore_test; release savepoint lore_test')
    throw error
  }
}
const users = [1, 2, 3, 4].map(i => `81000000-0000-0000-0000-${String(i).padStart(12, '0')}`)
const armies = users.map(id => id.replace('81000000', '82000000'))
const campaigns = [1, 2, 3].map(i => `83000000-0000-0000-0000-${String(i).padStart(12, '0')}`)
const battles = campaigns.map(id => id.replace('83000000', '84000000'))
const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fictional history, not a game result.' }] }] }
type Entry = { id: string; army_id: string; author_id: string; title: string; content: unknown; revision: number; status: string; visibility: string; published_at: string | null; campaign_id: string | null; associated_battle_id: string | null; cover_image_path: string | null }
async function as(user: string | null) {
  await pg.exec('reset role')
  await query("select set_config('request.jwt.claim.sub',$1,false)", [user || ''])
  await pg.exec(user ? 'set role authenticated' : 'set role anon')
}
async function save(data: object = {}, previous?: Entry, aid = armies[0]) {
  return (await query<Entry>('select * from public.save_lore_entry($1,$2,$3,$4)', [aid, { title: 'Origins', content: body, ...data }, previous?.id || null, previous?.revision || null])).rows[0]
}
async function rows(table = 'army_lore_entries') { return (await query(`select * from public.${table}`)).rows }
beforeAll(async () => {
  await pg.exec(`
    create role anon; create role authenticated; create schema auth; create schema storage;
    grant usage on schema public,auth,storage to anon,authenticated;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    grant select,insert,delete on storage.objects to anon,authenticated;
  `)
  const directory = new URL('../../supabase/migrations/', import.meta.url)
  for (const file of (await readdir(directory)).filter(file => file.endsWith('.sql')).sort()) await pg.exec(await readFile(new URL(file, directory), 'utf8'))
  for (const [i, user] of users.entries()) {
    await query('insert into auth.users values($1)', [user])
    await query("insert into public.armies(id,name,faction,owner_id) values($1,'Chronicle force','Test',$2)", [armies[i], user])
  }
  await query('insert into public.global_admins(player_id) values($1)', [users[3]])
  for (const [i, cid] of campaigns.entries()) {
    await query("insert into public.campaigns(id,name,created_by,is_published,status) values($1,'Chronicle campaign',$2,$3,'Active')", [cid, users[0], i !== 1])
    for (let j = 0; j < 3; j++) await query('insert into public.campaign_members(campaign_id,player_id,role) values($1,$2,$3)', [cid, users[j], j ? 'Member' : 'CampaignAdmin'])
    for (const aid of (i === 2 ? [armies[1], armies[2]] : armies.slice(0, 3))) await query('insert into public.campaign_armies values($1,$2)', [cid, aid])
    await query("insert into public.battles(id,campaign_id,mission,battle_date,status,submitted_by) values($1,$2,'Actual game','2026-12-19','Confirmed',$3)", [battles[i], cid, users[0]])
    for (const j of (i === 2 ? [1, 2] : [0, 1])) await query('insert into public.battle_participants(battle_id,player_id,army_id,result) values($1,$2,$3,$4)', [battles[i], users[j], armies[j], j === (i === 2 ? 1 : 0) ? 'Win' : 'Loss'])
  }
}, 30000)
beforeEach(async () => { await pg.exec('reset role; begin'); transactional = true; await as(users[0]) })
afterEach(async () => { transactional = false; await pg.exec('rollback; reset role') })
afterAll(async () => { await pg.close() })
describe('Army Chronicles database contract', () => {
  it('creates optional private drafts without any battle and requires actual text to publish', async () => {
    const draft = await save({ title: '', content: { type: 'doc', content: [{ type: 'paragraph' }] } })
    expect(draft).toMatchObject({ status: 'Draft', visibility: 'Private', author_id: users[0], associated_battle_id: null })
    await expect(save({ status: 'Published', content: { type: 'doc', content: [{ type: 'paragraph' }] } }, draft)).rejects.toThrow(/title and article text/)
    await expect(save({ title: '\t\n', status: 'Published' }, draft)).rejects.toThrow()
    const published = await save({ status: 'Published', visibility: 'Public' }, draft)
    expect(published.published_at).not.toBeNull()
    const edited = await save({ title: 'Edited', status: 'Published', visibility: 'Public' }, published)
    expect(edited.published_at).toEqual(published.published_at)
  })
  it('enforces authorship, immutable ownership, and RPC-only mutations', async () => {
    await expect(save({ author_id: users[1] })).rejects.toThrow(/Unsupported/)
    const entry = await save()
    await expect(query('update public.army_lore_entries set author_id=$1 where id=$2', [users[1], entry.id])).rejects.toThrow(/permission denied/)
    await expect(query('delete from public.army_lore_entries')).rejects.toThrow(/permission denied/)
    await as(users[1])
    expect((await query('select * from public.lore_cover_paths($1)', [entry.id])).rows).toEqual([])
    await expect(save({}, entry)).rejects.toThrow(/owner or global/)
    await expect(save({}, undefined, armies[0])).rejects.toThrow(/owner or global/)
    await as(users[3])
    const adminEntry = await save()
    expect(adminEntry.author_id).toBe(users[3])
    expect((await save({ title: 'Moderated' }, entry)).author_id).toBe(users[0])
  })
  it('keeps public, member-only, private, and draft visibility separate', async () => {
    await save({ status: 'Published', visibility: 'Public', title: 'Public' })
    await save({ status: 'Published', visibility: 'Private', title: 'Private' })
    await save({ status: 'Published', visibility: 'Campaign Members', campaign_id: campaigns[0], title: 'Members' })
    await save({ visibility: 'Public', title: 'Draft' })
    await as(null)
    expect((await rows()).map(row => row.title)).toEqual(['Public'])
    await as(users[1])
    expect((await rows()).map(row => row.title).sort()).toEqual(['Members', 'Public'])
    await pg.exec('reset role')
    await query('update public.campaign_members set is_active=false where player_id=$1', [users[1]])
    await as(users[1])
    expect((await rows()).map(row => row.title)).toEqual(['Public'])
    await as(users[3])
    expect(await rows()).toHaveLength(4)
    await as(users[0])
    await expect(save({ visibility: 'Campaign Members' })).rejects.toThrow(/check constraint/)
  })
  it('validates eligible campaigns/battles and permits both army perspectives', async () => {
    const first = await save({ associated_battle_id: battles[0], status: 'Published', visibility: 'Public' })
    expect(first.campaign_id).toBe(campaigns[0])
    await expect(save({ associated_battle_id: battles[2] })).rejects.toThrow(/not eligible/)
    await expect(save({ associated_battle_id: battles[0], campaign_id: campaigns[1] })).rejects.toThrow(/do not match/)
    await as(users[1])
    const second = await save({ associated_battle_id: battles[0] }, undefined, armies[1])
    expect(second.associated_battle_id).toBe(first.associated_battle_id)
    await as(users[0])
    const changed = await save({ associated_battle_id: battles[1] }, first)
    expect(changed.campaign_id).toBe(campaigns[1])
    expect((await save({ associated_battle_id: null, campaign_id: campaigns[1] }, changed)).associated_battle_id).toBeNull()
  })
  it('hides linked public narratives when the battle/campaign is inaccessible without rewriting them', async () => {
    const entry = await save({ status: 'Published', visibility: 'Public', associated_battle_id: battles[1] })
    await as(null)
    expect(await rows()).toHaveLength(0)
    await as(users[1])
    expect(await rows()).toHaveLength(1)
    await pg.exec('reset role')
    await query("update public.battles set status='Rejected' where id=$1", [battles[1]])
    await query('update public.campaign_members set is_active=false where campaign_id=$1', [campaigns[1]])
    await as(users[0])
    expect((await save({ title: 'Still editable', status: 'Published', visibility: 'Public', associated_battle_id: battles[1], campaign_id: campaigns[1] }, entry)).content).toEqual(body)
    await as(users[1])
    expect(await rows()).toHaveLength(0)
    await as(users[0])
    expect(await rows()).toHaveLength(1)
  })
  it('preserves articles through battle correction/rejection/deletion, retaining campaign privacy', async () => {
    const entry = await save({ associated_battle_id: battles[1], status: 'Published', visibility: 'Public' })
    await query('select public.revise_battle($1,1,$2)', [battles[1], { mission: 'Corrected game', battle_date: '2026-12-19', participants: [1, 2].map((j, i) => ({ player_id: users[j], army_id: armies[j], result: i ? 'Loss' : 'Win' })) }])
    await query("select public.resolve_battle($1,2,'Rejected','Fixture reason')", [battles[1]])
    expect((await rows())[0]).toMatchObject({ title: entry.title, content: body, revision: entry.revision, status: entry.status })
    await pg.exec('reset role')
    await query('delete from public.moderation_log where battle_id=$1', [battles[1]])
    await query('delete from public.battles where id=$1', [battles[1]])
    const stored = (await rows())[0]
    expect(stored).toMatchObject({ associated_battle_id: null, campaign_id: campaigns[1], content: body })
    await as(null)
    expect(await rows()).toHaveLength(0)
  })
  it('detects stale saves without overwriting newer article content', async () => {
    const entry = await save()
    await save({ title: 'Latest' }, entry)
    await expect(save({ title: 'Stale' }, entry)).rejects.toThrow(/Chronicle changed/)
    expect((await rows())[0].title).toBe('Latest')
  })
  it('rejects executable/unsupported JSON, unsafe links, and excessive documents', async () => {
    for (const content of [
      { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://example.com/track' } }] },
      { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 } }] },
      { type: 'doc', content: [{ type: 'paragraph', attrs: { onclick: 'alert(1)' } }] },
      { type: 'doc', content: [{ type: 'text', text: 'bad block' }] },
      ...['javascript:alert(1)', 'data:text/html,hi', 'https://example.com\nattack'].map(href => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href } }] }] }] })),
      { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(200001) }] }] },
      { type: 'doc', content: [{ type: 'paragraph', content: Array.from({ length: 5001 }, () => ({ type: 'hardBreak' })) }] },
    ]) await expect(save({ content })).rejects.toThrow()
  })
  it('accepts all supported formatting without restricting category content', async () => {
    const text = { type: 'text', text: 'Archive', marks: [{ type: 'bold' }, { type: 'italic' }, { type: 'link', attrs: { href: 'https://example.com/archive' } }] }
    const content = { type: 'doc', content: [
      { type: 'heading', attrs: { level: 2 }, content: [text] },
      { type: 'blockquote', content: [{ type: 'paragraph', content: [text, { type: 'hardBreak' }] }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text] }] }] },
      { type: 'orderedList', attrs: { start: 2 }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text] }] }] },
    ] }
    expect((await save({ content, category: 'Character Biography' })).content).toEqual(content)
    const related = '84000000-0000-0000-0000-000000000009'
    await pg.exec('reset role')
    await query("insert into public.battles(id,campaign_id,mission,battle_date,status,submitted_by) values($1,$2,'Another force','2026-12-19','Confirmed',$3)", [related, campaigns[0], users[1]])
    await query("insert into public.battle_participants(battle_id,player_id,army_id,result) values($1,$2,$3,'Win')", [related, users[1], armies[1]])
    await as(users[0])
    expect((await save({ associated_battle_id: related })).associated_battle_id).toBe(related)
    const options = (await query<{ id: string; involves_army: boolean }>('select * from public.lore_battle_options($1)', [armies[0]])).rows
    expect(options[0].involves_army).toBe(true)
    expect(options.some(option => option.id === related && !option.involves_army)).toBe(true)
  })
  it('does not let a revoked global-admin uploader retain access to a private current cover', async () => {
    await as(users[3])
    const entry = await save()
    const path = `${users[3]}/${entry.id}/85000000-0000-0000-0000-000000000003.png`
    await query("insert into storage.objects(bucket_id,name) values('chronicle-covers',$1)", [path])
    await query('select public.set_lore_cover($1,$2,$3)', [entry.id, entry.revision, path])
    await pg.exec('reset role')
    await query('delete from public.global_admins where player_id=$1', [users[3]])
    await as(users[3])
    expect((await query("select * from storage.objects where bucket_id='chronicle-covers'")).rows).toHaveLength(0)
    expect((await query("delete from storage.objects where bucket_id='chronicle-covers' returning id")).rows).toHaveLength(0)
  })
  it('enforces cover visibility, path ownership, immutable references, and cleanup before delete', async () => {
    const entry = await save()
    const path = `${users[0]}/${entry.id}/85000000-0000-0000-0000-000000000001.png`
    await query("insert into storage.objects(bucket_id,name) values('chronicle-covers',$1)", [path])
    const covered = (await query<Entry>('select * from public.set_lore_cover($1,$2,$3)', [entry.id, entry.revision, path])).rows[0]
    expect((await query('select * from public.lore_cover_paths($1)', [entry.id])).rows).toEqual([{ path }])
    await as(null)
    expect((await query("select * from storage.objects where bucket_id='chronicle-covers'")).rows).toHaveLength(0)
    await as(users[1])
    await expect(query("insert into storage.objects(bucket_id,name) values('chronicle-covers',$1)", [`${users[1]}/${entry.id}/85000000-0000-0000-0000-000000000002.png`])).rejects.toThrow(/row-level/)
    await as(users[0])
    const published = await save({ visibility: 'Public', status: 'Published' }, covered)
    await as(null)
    expect((await query("select * from storage.objects where bucket_id='chronicle-covers'")).rows).toHaveLength(1)
    await as(users[0])
    await expect(query('select public.delete_lore_entry($1,$2)', [entry.id, published.revision])).rejects.toThrow(/Storage/)
    await expect(query('select public.set_lore_cover($1,$2)', [entry.id, published.revision])).rejects.toThrow(/Storage/)
    await query("delete from storage.objects where bucket_id='chronicle-covers' and name=$1", [path])
    await query('select public.delete_lore_entry($1,$2)', [entry.id, published.revision])
    expect(await rows()).toHaveLength(0)
  })
  it('never changes actual battle, campaign, response, or achievement data when writing lore', async () => {
    const snapshot = async () => {
      await pg.exec('reset role')
      const data = []
      for (const table of ['battles', 'battle_participants', 'battle_responses', 'campaigns']) data.push(await rows(table))
      const metrics = (await query('select * from public.achievement_summary($1)', [users[0]])).rows
      await as(users[0])
      return { data, metrics }
    }
    const before = await snapshot()
    const entry = await save({ status: 'Published', visibility: 'Public', associated_battle_id: battles[0] })
    const updated = await save({ title: 'Different fictional outcome', status: 'Published', visibility: 'Private' }, entry)
    await query('select public.delete_lore_entry($1,$2)', [updated.id, updated.revision])
    expect(await snapshot()).toEqual(before)
  })
  it('replays hosted authorization verification without retaining fixtures', async () => {
    await pg.exec('reset role')
    const before = (await pg.query<{ count: number }>('select count(*)::integer as count from auth.users')).rows[0].count
    await pg.exec(await readFile(new URL('../../scripts/check-chronicles.sql', import.meta.url), 'utf8'))
    const after = (await pg.query<{ count: number }>('select count(*)::integer as count from auth.users')).rows[0].count
    expect(after).toBe(before)
  })
})
