import { expect, test, type Page } from '@playwright/test'
import type { LoreRow } from '../../src/lib/chronicles'

const base = 'http://127.0.0.1:5176/40k-campaign-command/'
const owner = '81000000-0000-0000-0000-000000000001'
const member = '81000000-0000-0000-0000-000000000002'
const army = '82000000-0000-0000-0000-000000000001'
const campaign = '83000000-0000-0000-0000-000000000001'
const battle = '84000000-0000-0000-0000-000000000001'
const publicId = '85000000-0000-0000-0000-000000000001'
const privateId = '85000000-0000-0000-0000-000000000002'
const timestamp = '2026-12-19T00:00:00Z'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=', 'base64')
const content = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
async function fixtures(page: Page, mode: 'owner' | 'visitor' | 'member' = 'owner', failCover = false) {
  const viewer = mode === 'owner' ? owner : mode === 'member' ? member : null
  if (viewer) {
    const expires = Math.floor(Date.now() / 1000) + 3600
    const user = { id: viewer, email: 'fixture@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} }
    const token = `${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: viewer, role: 'authenticated', exp: expires })).toString('base64url')}.fixture-signature`
    await page.addInitScript(({ user, token, expires }) => {
      localStorage.setItem('sb-127-auth-token', JSON.stringify({ user, access_token: token, refresh_token: 'fixture-refresh', expires_at: expires, expires_in: 3600, token_type: 'bearer' }))
    }, { user, token, expires })
  }
  const original: LoreRow = { id: publicId, army_id: army, author_id: owner, title: 'The first watch', subtitle: 'A fictional account.', content: content('An in-universe story, separate from the actual result.'), content_version: 1, category: 'Battle Chronicle', cover_image_path: null, campaign_id: campaign, associated_battle_id: battle, visibility: 'Public', status: 'Published', revision: 1, created_at: timestamp, updated_at: timestamp, published_at: timestamp }
  let entries: LoreRow[] = [original, { ...original, id: privateId, title: 'Private dispatch', content: content('Secret draft text'), associated_battle_id: null, campaign_id: null, visibility: 'Private', status: 'Draft', published_at: null }]
  const files = new Set<string>()
  const gameWrites: string[] = []
  let sequence = 10
  const joined = (row: LoreRow) => ({ ...row, army: { name: 'Chronicle legion' }, author: { display_name: 'Commander Vale', username: 'vale' }, campaign: row.campaign_id ? { name: 'Narrative front' } : null, battle: row.associated_battle_id ? { mission: 'Actual tabletop battle', battle_date: '2026-12-19', status: 'Confirmed' } : null })
  await page.route('http://127.0.0.1:54321/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    const table = url.pathname.split('/').pop()
    if (['battles', 'battle_participants', 'battle_responses', 'campaigns'].includes(table || '') && !['GET', 'HEAD'].includes(method)) gameWrites.push(table!)
    if (url.pathname.startsWith('/storage/v1/object/sign/')) {
      const path = url.pathname.replace('/storage/v1/object/sign/', '')
      return method === 'POST' ? route.fulfill({ json: { signedURL: `/object/sign/${path}?token=fixture` } }) : route.fulfill({ contentType: 'image/png', body: png })
    }
    if (url.pathname === '/storage/v1/object/chronicle-covers' && method === 'DELETE') {
      for (const path of request.postDataJSON().prefixes || []) files.delete(path)
      return route.fulfill({ json: [] })
    }
    if (url.pathname.startsWith('/storage/v1/object/chronicle-covers/')) {
      if (failCover) { failCover = false; return route.fulfill({ status: 503, json: { statusCode: '503', error: 'Offline', message: 'Cover offline' } }) }
      files.add(url.pathname.replace('/storage/v1/object/chronicle-covers/', ''))
      return route.fulfill({ json: { Key: url.pathname, Id: 'fixture-object' } })
    }
    if (url.pathname.includes('/rpc/')) {
      const args = request.postDataJSON()
      if (table === 'lore_campaign_options') return route.fulfill({ json: [{ id: campaign, name: 'Narrative front', status: 'Active' }] })
      if (table === 'lore_battle_options') return route.fulfill({ json: [{ id: battle, mission: 'Actual tabletop battle', battle_date: '2026-12-19', campaign_id: campaign, campaign_name: 'Narrative front', commanders: 'Commander Ash', result: 'Win', involves_army: true }] })
      if (table === 'lore_cover_paths') return route.fulfill({ json: [...files].filter(path => path.split('/')[1] === args.eid).map(path => ({ path })) })
      const current = entries.find(entry => entry.id === args.eid)
      if (table === 'save_lore_entry' || table === 'set_lore_cover' || table === 'delete_lore_entry') {
        if (mode !== 'owner') return route.fulfill({ status: 403, json: { message: 'Army owner or global administrator required' } })
        if (current && current.revision !== args.expected_revision) return route.fulfill({ status: 409, json: { message: 'Chronicle changed. Reload before saving' } })
      }
      if (table === 'save_lore_entry') {
        const row: LoreRow = {
          ...(current || { ...original, id: `85000000-0000-0000-0000-${String(sequence++).padStart(12, '0')}`, associated_battle_id: null, campaign_id: null, published_at: null }),
          ...args.data, revision: current ? current.revision + 1 : 1, updated_at: timestamp,
          published_at: args.data.status === 'Published' ? current?.published_at || timestamp : current?.published_at || null,
        }
        entries = [...entries.filter(entry => entry.id !== row.id), row]
        return route.fulfill({ json: row })
      }
      if (table === 'set_lore_cover' && current) {
        const row = { ...current, cover_image_path: args.path || null, revision: current.revision + 1 }
        entries = entries.map(entry => entry.id === row.id ? row : entry)
        return route.fulfill({ json: row })
      }
      if (table === 'delete_lore_entry') { entries = entries.filter(entry => entry.id !== args.eid); return route.fulfill({ body: '' }) }
      return route.fulfill({ json: [] })
    }
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: { id: viewer, app_metadata: {}, user_metadata: {} } })
    let rows: object[] = []
    if (table === 'armies') rows = [{ id: army, owner_id: owner, name: 'Chronicle legion', faction: 'Imperium', subfaction: '', description: 'Existing army lore.', main_image_path: null, created_at: timestamp }]
    if (table === 'profiles') rows = [{ id: owner, username: 'vale', display_name: 'Commander Vale', theme: 'imperium', created_at: timestamp }, { id: member, username: 'ash', display_name: 'Commander Ash', theme: 'imperium', created_at: timestamp }]
    if (table === 'battles') rows = [{ id: battle, campaign_id: campaign, mission: 'Actual tabletop battle', battle_date: '2026-12-19', status: 'Confirmed', revision: 1, points_limit: 2000, submitted_by: owner, description: '' }]
    if (table === 'campaign_members') rows = [{ id: 'owner-member', player_id: owner, campaign_id: campaign, role: 'CampaignAdmin', is_active: true }, { id: 'other-member', player_id: member, campaign_id: campaign, role: 'Member', is_active: true }]
    if (table === 'army_lore_entries') {
      let visible = entries.filter(entry => mode === 'owner' || (entry.status === 'Published' && entry.visibility === 'Public'))
      for (const field of ['id', 'army_id', 'status', 'category', 'campaign_id', 'associated_battle_id', 'cover_image_path'] as const) {
        const value = url.searchParams.get(field)
        if (value?.startsWith('eq.')) visible = visible.filter(entry => entry[field] === value.slice(3))
      }
      const search = url.searchParams.get('or')?.match(/title[.]ilike[.]"%([^"]*)%"/)?.[1]
      if (search) visible = visible.filter(entry => `${entry.title} ${entry.subtitle}`.toLowerCase().includes(search.toLowerCase()))
      rows = visible.map(joined)
    }
    const single = request.headers().accept?.includes('vnd.pgrst.object')
    if (single && !rows.length) return route.fulfill({ status: 406, json: { code: 'PGRST116', message: 'No visible record' } })
    return route.fulfill({ json: single ? rows[0] : rows })
  })
  return { gameWrites, entries: () => entries, files }
}

test('owner writes and previews formatted general lore, saves a private draft, then publishes', async ({ page }) => {
  const data = await fixtures(page)
  await page.goto(`${base}#/armies/${army}?tab=chronicles`)
  await page.getByRole('link', { name: 'New chronicle entry' }).click()
  await expect(page.getByLabel('Chronicle visibility')).toHaveValue('Private')
  await page.getByLabel('Chronicle title').fill('Origins of the Dawn')
  await page.getByRole('textbox', { name: 'Chronicle article content' }).fill('Our fictional founding story.')
  await page.getByRole('textbox', { name: 'Chronicle article content' }).press('ControlOrMeta+a')
  await page.getByRole('button', { name: 'Bold', exact: true }).click()
  await page.getByRole('button', { name: 'Preview article' }).click()
  await expect(page.getByRole('region', { name: 'Article preview' }).locator('strong')).toContainText('founding story')
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect(page).toHaveURL(/chronicles\/[0-9a-f-]+\/edit$/)
  expect(data.entries().find(entry => entry.title === 'Origins of the Dawn')).toMatchObject({ status: 'Draft', visibility: 'Private', associated_battle_id: null, campaign_id: null })
  await page.getByLabel('Chronicle visibility').selectOption('Public')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Publish chronicle' }).click()
  await expect(page.getByRole('heading', { name: 'Origins of the Dawn', exact: true })).toBeVisible()
  await expect(page.getByText('An in-universe narrative, not an authoritative record of tabletop results.')).toBeVisible()
  expect(data.gameWrites).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
test('optional battle references include context and appear on the actual battle page', async ({ page }) => {
  const data = await fixtures(page)
  await page.goto(`${base}#/armies/${army}/chronicles/new`)
  await page.getByLabel('Chronicle title').fill('Another perspective')
  await page.getByRole('textbox', { name: 'Chronicle article content' }).fill('A fictional account of the engagement.')
  await page.getByLabel('Associated battle (optional)').selectOption(battle)
  await expect(page.getByLabel('Associated campaign (optional)')).toHaveValue(campaign)
  await page.getByLabel('Chronicle visibility').selectOption('Public')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Publish chronicle' }).click()
  await page.getByRole('link', { name: /Battle: Actual tabletop battle/ }).click()
  const related = page.getByRole('region', { name: 'Related Army Chronicles' })
  await expect(related.getByRole('link', { name: 'Another perspective', exact: true })).toBeVisible()
  await expect(related.getByRole('link', { name: 'The first watch', exact: true })).toBeVisible()
  await expect(page.getByText('No written report submitted.')).toBeVisible()
  expect(data.gameWrites).toEqual([])
})
test('cover upload and confirmed deletion preserve actual game records', async ({ page }) => {
  const data = await fixtures(page)
  await page.goto(`${base}#/armies/${army}/chronicles/new`)
  await page.getByLabel('Chronicle title').fill('Illustrated archive')
  await page.getByRole('textbox', { name: 'Chronicle article content' }).fill('A story with an optional cover.')
  await page.getByLabel('Cover image (optional)').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: png })
  await page.getByLabel('Chronicle visibility').selectOption('Public')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Publish chronicle' }).click()
  await expect(page.getByRole('heading', { name: 'Illustrated archive', exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Illustrated archive' })).toBeVisible()
  expect(data.files.size).toBe(1)
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Delete chronicle', exact: true }).click()
  await expect(page).toHaveURL(/tab=chronicles/)
  expect(data.files.size).toBe(0)
  expect(data.entries().some(entry => entry.title === 'Illustrated archive')).toBe(false)
  expect(data.gameWrites).toEqual([])
})
test('a cover failure leaves saved text recoverable and retries do not create duplicate articles', async ({ page }) => {
  const data = await fixtures(page, 'owner', true)
  await page.goto(`${base}#/armies/${army}/chronicles/new`)
  await page.getByLabel('Chronicle title').fill('Recoverable draft')
  await page.getByRole('textbox', { name: 'Chronicle article content' }).fill('This narrative survives a failed cover upload.')
  await page.getByLabel('Cover image (optional)').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: png })
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Article text is saved')
  expect(data.entries().filter(entry => entry.title === 'Recoverable draft')).toHaveLength(1)
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect(page).toHaveURL(/chronicles\/[0-9a-f-]+\/edit$/)
  expect(data.entries().filter(entry => entry.title === 'Recoverable draft')).toHaveLength(1)
})
test('visitors read public narratives but cannot discover drafts or edit another army', async ({ page }) => {
  await fixtures(page, 'visitor')
  await page.goto(`${base}#/armies/${army}?tab=chronicles`)
  await expect(page.getByRole('link', { name: 'The first watch', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Drafts', exact: true })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'New chronicle entry' })).toHaveCount(0)
  await page.getByRole('link', { name: 'The first watch', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Edit chronicle' })).toHaveCount(0)
  await page.goto(`${base}#/armies/${army}/chronicles/${privateId}`)
  await expect(page.getByRole('alert')).toContainText('Chronicle not found')
  await expect(page.getByText('Secret draft text')).toHaveCount(0)
})
test('campaign membership does not grant army article editing permission', async ({ page }) => {
  await fixtures(page, 'member')
  await page.goto(`${base}#/armies/${army}/chronicles/new`)
  await expect(page.getByRole('alert')).toContainText('Only the army owner')
  await expect(page.getByRole('textbox', { name: 'Chronicle article content' })).toHaveCount(0)
})
test('archive search/category filters and explicit unpublishing preserve the article', async ({ page }) => {
  const data = await fixtures(page)
  await page.goto(`${base}#/armies/${army}?tab=chronicles`)
  await page.getByLabel('Search chronicles').fill('unmatched')
  await expect(page.getByRole('heading', { name: 'No chronicles found' })).toBeVisible()
  await page.getByLabel('Search chronicles').fill('')
  await page.getByLabel('Chronicle category').selectOption('Army History')
  await expect(page.getByRole('link', { name: 'The first watch', exact: true })).toHaveCount(0)
  await page.getByLabel('Chronicle category').selectOption('Battle Chronicle')
  await page.getByRole('link', { name: 'The first watch', exact: true }).click()
  await page.getByRole('link', { name: 'Edit chronicle' }).click()
  await page.getByLabel('Chronicle title').fill('Revised watch')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Unpublish and save draft' }).click()
  await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeVisible()
  expect(data.entries().find(entry => entry.id === publicId)).toMatchObject({ status: 'Draft', title: 'Revised watch' })
  expect(data.gameWrites).toEqual([])
})
test('owners can replace and remove a cover without discarding article text', async ({ page }) => {
  const data = await fixtures(page)
  await page.goto(`${base}#/armies/${army}/chronicles/${privateId}/edit`)
  for (let i = 0; i < 2; i++) {
    await page.getByLabel('Cover image (optional)').setInputFiles({ name: `cover-${i}.png`, mimeType: 'image/png', buffer: png })
    await page.getByRole('button', { name: 'Save draft', exact: true }).click()
    await expect(page.getByLabel('Remove saved cover when saving')).toBeVisible()
    await expect.poll(() => data.files.size).toBe(1)
  }
  await page.getByLabel('Remove saved cover when saving').check()
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect(page.getByLabel('Remove saved cover when saving')).toHaveCount(0)
  expect(data.files.size).toBe(0)
  expect(data.entries().find(entry => entry.id === privateId)?.content).toEqual(content('Secret draft text'))
})
