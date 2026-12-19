import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link, useBeforeUnload, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../contexts/AuthContext'
import { useAction } from '../hooks/useAction'
import { api } from '../services/api'
import { deleteLore, loreBattles, loreCampaigns, loreEntry, removeLoreCover, retryLoreCleanup, saveLore, uploadLoreCover, validateLoreCover, type LoreEntry, type LoreInput } from '../services/chronicles'
import { EMPTY_LORE, LORE_CATEGORIES, LORE_VISIBILITIES, loreText, validateLoreDocument, type LoreRow } from '../lib/chronicles'
import { date, message } from '../lib/utils'
import { ChronicleCover, chronicleUrl } from '../components/Chronicles'
import { LoreContent } from '../components/LoreContent'
import { Button } from '../components/ui/button'
import { Badge, ErrorBox, Feedback, Field, Loading, PageHeader, RequireLogin } from '../components/ui/shared'
import type { Army } from '../types/domain'

const LoreEditor = lazy(() => import('../components/LoreEditor').then(module => ({ default: module.LoreEditor })))

export function ChroniclePage() {
  const { armyId = '', entryId = '' } = useParams()
  const { user } = useAuth()
  const navigate = useNavigate()
  const action = useAction()
  const entry = useQuery({ queryKey: ['lore', 'entry', entryId, armyId, user?.id || 'anonymous'], queryFn: () => loreEntry(entryId, armyId) })
  const army = useQuery({ queryKey: ['army', armyId], queryFn: () => api.army(armyId) })
  const admins = useQuery({ queryKey: ['admins', user?.id], queryFn: api.admins, enabled: !!user })
  if (entry.isPending) return <Loading />
  if (entry.error || !entry.data) return <ErrorBox error="Chronicle not found, not currently accessible, or unavailable. Sign in if you have access." />
  const record = entry.data
  const manage = !!user && (army.data?.owner_id === user.id || !!admins.data?.some(admin => admin.player_id === user.id))
  return <div className="chronicle-reader"><Link className="back-link" to={`/armies/${armyId}?tab=chronicles`}>← Army Chronicles</Link>
    <PageHeader eyebrow="FICTIONAL ARMY CHRONICLE" title={record.title || 'Untitled draft'} action={manage && <Button asChild variant="outline"><Link to={`${chronicleUrl(armyId, entryId)}/edit`}>Edit chronicle</Link></Button>}>
      <div className="actions"><Badge>{record.category}</Badge><Badge>{record.status}</Badge><span>{record.visibility}</span></div>
      {record.subtitle && <p className="chronicle-introduction">{record.subtitle}</p>}
      <p>By <Link to={`/players/${record.author_id}`}>{record.author?.display_name || 'Commander'}</Link> · {record.status === 'Published' && record.published_at ? `Published ${date(record.published_at)}` : 'Unpublished draft'}</p>
    </PageHeader>
    <p className="notice">An in-universe narrative, not an authoritative record of tabletop results.</p>
    <Feedback action={action} />
    {record.cover_image_path && <ChronicleCover path={record.cover_image_path} title={record.title} />}
    <article className="panel">{record.content_version === 1 ? <LoreContent content={record.content} /> : <ErrorBox error="Unsupported chronicle content version." />}</article>
    {(record.campaign_id || record.associated_battle_id) && <section className="panel"><h2>Archive references</h2>
      {record.campaign_id && <p>{record.campaign ? <Link to={`/campaigns/${record.campaign_id}`}>Campaign: {record.campaign.name}</Link> : 'Campaign details are not accessible.'}</p>}
      {record.associated_battle_id && <p>{record.battle ? <Link to={`/battles/${record.associated_battle_id}`}>Battle: {record.battle.mission} · {date(record.battle.battle_date)}</Link> : 'The associated battle is not accessible. No restricted battle details are shown.'}</p>}
    </section>}
    {manage && <section className="panel"><h2>Manage chronicle</h2><p className="muted">Deleting this fictional article does not delete or alter any battle or campaign.</p>
      <Button variant="destructive" disabled={action.pending} onClick={() => {
        if (window.confirm('Delete this chronicle and its cover permanently? Game records will not be changed.')) void action.run(() => deleteLore(record), () => navigate(`/armies/${armyId}?tab=chronicles`))
      }}>Delete chronicle</Button>
    </section>}
  </div>
}

export function ChronicleEditorPage() {
  const { armyId = '', entryId } = useParams()
  const { user } = useAuth()
  const army = useQuery({ queryKey: ['army', armyId], queryFn: () => api.army(armyId), enabled: !!user })
  const admins = useQuery({ queryKey: ['admins', user?.id], queryFn: api.admins, enabled: !!user })
  const entry = useQuery({ queryKey: ['lore', 'entry', entryId, armyId, user?.id || 'anonymous'], queryFn: () => loreEntry(entryId!, armyId), enabled: !!entryId && !!user })
  const manage = !!user && (army.data?.owner_id === user.id || !!admins.data?.some(admin => admin.player_id === user.id))
  let invalidContent = false
  if (entry.data) { try { validateLoreDocument(entry.data.content) } catch { invalidContent = true } }
  return <RequireLogin user={user}>{army.isPending || (entryId && entry.isPending) || (admins.isPending && army.data?.owner_id !== user?.id) ? <Loading /> :
    army.error || entry.error || !army.data ? <ErrorBox error="Army or chronicle unavailable. Check your access and try again." /> :
      !manage ? <ErrorBox error="Only the army owner or a global administrator can write chronicles." /> :
        entry.data && (entry.data.content_version !== 1 || invalidContent) ? <ErrorBox error="This chronicle uses unsupported content and cannot be edited safely." /> :
        <ChronicleForm key={`${entryId || 'new'}-${user!.id}`} army={army.data} initial={entry.data} userId={user!.id} />
  }</RequireLogin>
}
function ChronicleForm({ army, initial, userId }: { army: Army; initial?: LoreEntry; userId: string }) {
  const action = useAction()
  const cache = useQueryClient()
  const navigate = useNavigate()
  const [saved, setSaved] = useState<LoreRow | undefined>(initial)
  const [title, setTitle] = useState(initial?.title || '')
  const [subtitle, setSubtitle] = useState(initial?.subtitle || '')
  const [content, setContent] = useState(() => initial ? validateLoreDocument(initial.content) : EMPTY_LORE)
  const [category, setCategory] = useState(initial?.category || 'Other')
  const [visibility, setVisibility] = useState(initial?.visibility || 'Private')
  const [campaignId, setCampaignId] = useState(initial?.campaign_id || '')
  const [battleId, setBattleId] = useState(initial?.associated_battle_id || '')
  const [battlePage, setBattlePage] = useState(0)
  const [preview, setPreview] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [documentError, setDocumentError] = useState('')
  const [coverFile, setCoverFile] = useState<File | null>(null)
  const [coverError, setCoverError] = useState('')
  const [localCover, setLocalCover] = useState('')
  const [removeCover, setRemoveCover] = useState(false)
  const [cleanupPending, setCleanupPending] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const campaigns = useQuery({ queryKey: ['lore', 'campaign-options', army.id, userId], queryFn: () => loreCampaigns(army.id) })
  const battles = useQuery({ queryKey: ['lore', 'battle-options', army.id, campaignId, battlePage, userId], queryFn: () => loreBattles(army.id, campaignId, battlePage) })
  useBeforeUnload(event => { if (dirty) { event.preventDefault(); event.returnValue = '' } })
  useEffect(() => () => { if (localCover) URL.revokeObjectURL(localCover) }, [localCover])
  const changed = () => setDirty(true)
  async function persist(status: 'Draft' | 'Published') {
    if (action.pending || documentError) return
    if (status === 'Published' && !window.confirm(`Publish this fictional article with "${visibility}" visibility? Linked campaign/battle permissions can further restrict who can read it.`)) return
    if (status === 'Draft' && saved?.status === 'Published' && !window.confirm('Unpublish this article and save the current text as a draft?')) return
    await action.run(async () => {
      if (status === 'Published' && (!title.trim() || !loreText(content).trim())) throw new Error('A title and article text are required to publish.')
      if (status === 'Published' && coverError) throw new Error('Choose a valid cover or clear the invalid file before publishing.')
      if (visibility === 'Campaign Members' && !campaignId) throw new Error('Choose a campaign for Campaign Members visibility.')
      const input: LoreInput = { title, subtitle, content, category, visibility, status, campaign_id: campaignId || null, associated_battle_id: battleId || null }
      let current = await saveLore(army.id, { ...input, status: !saved && coverFile ? 'Draft' : status }, saved)
      setSaved(current)
      if (coverFile) {
        const result = await uploadLoreCover(current, userId, coverFile)
        current = result.entry; setSaved(current); setCleanupPending(result.cleanupPending)
        setCoverFile(null); setLocalCover(''); if (fileInput.current) fileInput.current.value = ''
      } else if (removeCover) {
        current = await removeLoreCover(current); setSaved(current); setRemoveCover(false)
      }
      if (current.status !== status) { current = await saveLore(army.id, input, current); setSaved(current) }
      setDirty(false)
      return current
    }, current => {
      if (status === 'Published') navigate(chronicleUrl(army.id, current.id))
      else if (!initial) navigate(`${chronicleUrl(army.id, current.id)}/edit`, { replace: true })
    })
    await cache.invalidateQueries({ queryKey: ['lore'] })
  }
  return <div className="chronicle-writing"><Link className="back-link" to={`/armies/${army.id}?tab=chronicles`} onClick={event => {
    if (dirty && !window.confirm('Leave without saving the current changes?')) event.preventDefault()
  }}>← Army Chronicles</Link><PageHeader eyebrow="NARRATIVE ARCHIVE" title={saved ? 'Edit chronicle' : 'New chronicle entry'}>Write freely about {army.name}. No battle association or lore submission is required.</PageHeader>
    <Feedback action={action} /><ErrorBox error={campaigns.error || battles.error} />
    {saved && <p className="muted">Saved {saved.status.toLowerCase()} · Revision {saved.revision} · <Link to={chronicleUrl(army.id, saved.id)}>Open saved article</Link></p>}
    {cleanupPending && <p className="notice">The cover was saved, but an older file still needs cleanup. Use Retry cover cleanup.</p>}
    <form className="panel stack" onSubmit={event => event.preventDefault()}>
      <Field label="Chronicle title"><input maxLength={160} value={title} disabled={action.pending} onChange={event => { setTitle(event.target.value); changed() }} /></Field>
      <Field label="Subtitle or introduction (optional)"><textarea maxLength={500} rows={3} value={subtitle} disabled={action.pending} onChange={event => { setSubtitle(event.target.value); changed() }} /></Field>
      <div className="form-grid">
        <Field label="Article category" hint="A label only; it never limits what you may write."><select value={category} disabled={action.pending} onChange={event => { setCategory(event.target.value); changed() }}>{LORE_CATEGORIES.map(value => <option key={value}>{value}</option>)}</select></Field>
        <Field label="Chronicle visibility"><select value={visibility} disabled={action.pending} onChange={event => { setVisibility(event.target.value); changed() }}>{LORE_VISIBILITIES.map(value => <option key={value}>{value}</option>)}</select></Field>
      </div>
      <p className="notice">Drafts and Private entries are restricted to army owners and global admins. Campaign Members means active members of the selected campaign. Public entries linked to restricted campaigns or battles remain hidden from readers without that access. Do not publish sensitive information in your narrative.</p>
      <div className="actions"><Button variant={!preview ? 'default' : 'ghost'} disabled={action.pending} onClick={() => setPreview(false)}>Write</Button><Button variant={preview ? 'default' : 'ghost'} disabled={action.pending || !!documentError} onClick={() => setPreview(true)}>Preview article</Button></div>
      <div hidden={preview}><Suspense fallback={<Loading />}><LoreEditor initial={content} disabled={action.pending} onChange={value => { setContent(value); changed() }} onDocumentError={setDocumentError} /></Suspense></div>
      {preview && <section aria-label="Article preview"><p className="eyebrow">FICTIONAL CHRONICLE · PREVIEW</p><h2>{title || 'Untitled draft'}</h2><p className="chronicle-introduction">{subtitle}</p>
        {localCover ? <img className="chronicle-cover" src={localCover} alt="Selected cover preview" /> : saved?.cover_image_path && !removeCover && <ChronicleCover path={saved.cover_image_path} title={title} />}
        <LoreContent content={content} /></section>}
      <fieldset className="participant-form"><legend>Optional archive references</legend>
        <Field label="Associated campaign (optional)"><select value={campaignId} disabled={action.pending} onChange={event => { setCampaignId(event.target.value); setBattleId(''); setBattlePage(0); changed() }}>
          <option value="">No campaign — general army lore</option>{campaignId && !campaigns.data?.some(campaign => campaign.id === campaignId) && <option value={campaignId}>{initial?.campaign?.name || 'Existing campaign (details unavailable)'}</option>}
          {campaigns.data?.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
        </select></Field>
        <Field label="Associated battle (optional)"><select value={battleId} disabled={action.pending || battles.isPending} onChange={event => {
          setBattleId(event.target.value)
          const selected = battles.data?.find(battle => battle.id === event.target.value)
          if (selected) setCampaignId(selected.campaign_id)
          changed()
        }}>
          <option value="">No associated battle</option>{battleId && !battles.data?.some(battle => battle.id === battleId) && <option value={battleId}>{initial?.battle?.mission || 'Existing battle (details unavailable on this page)'}</option>}
          {battles.data?.map(battle => <option key={battle.id} value={battle.id}>{battle.involves_army ? 'This army' : 'Related campaign'} · {date(battle.battle_date)} · {battle.campaign_name} · {battle.mission} · {battle.commanders || 'No other commanders'} · {battle.result || 'Army not fielded'}</option>)}
        </select></Field>
        <div className="actions"><Button variant="ghost" disabled={action.pending || battlePage === 0} onClick={() => setBattlePage(page => page - 1)}>Previous battle options</Button><Button variant="ghost" disabled={action.pending || (battles.data?.length || 0) < 25} onClick={() => setBattlePage(page => page + 1)}>More battle options</Button></div>
        <p className="muted">The army's battles appear first, followed by battles in its eligible campaigns. A blank tabletop report does not prevent a reference. Game results are never changed.</p>
      </fieldset>
      <Field label="Cover image (optional)" hint="JPEG, PNG, or WebP; up to 8 MiB. Text is saved before uploading a cover."><input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" disabled={action.pending} onChange={event => {
        setCoverError(''); setCoverFile(null); setLocalCover('')
        const file = event.target.files?.[0]
        if (file) { try { validateLoreCover(file); setCoverFile(file); setLocalCover(URL.createObjectURL(file)); setRemoveCover(false); changed() } catch (error) { setCoverError(message(error)) } }
      }} /></Field><ErrorBox error={coverError} />
      {coverError && <Button variant="ghost" onClick={() => { setCoverError(''); if (fileInput.current) fileInput.current.value = '' }}>Clear invalid cover</Button>}
      {saved?.cover_image_path && <label className="checkbox"><input type="checkbox" checked={removeCover} disabled={action.pending || !!coverFile} onChange={event => { setRemoveCover(event.target.checked); changed() }} />Remove saved cover when saving</label>}
      <div className="actions"><Button disabled={action.pending || !!documentError} variant="outline" onClick={() => void persist('Draft')}>{saved?.status === 'Published' ? 'Unpublish and save draft' : 'Save draft'}</Button>
        <Button disabled={action.pending || !!documentError} onClick={() => void persist('Published')}>{saved?.status === 'Published' ? 'Publish changes' : 'Publish chronicle'}</Button>
        {saved && <Button variant="ghost" disabled={action.pending} onClick={() => action.run(() => retryLoreCleanup(userId, saved.id), () => setCleanupPending(false))}>Retry cover cleanup</Button>}
      </div>
      <p className="muted">Save a draft before leaving. Publishing is a deliberate action; lore is never generated or required automatically.</p>
    </form>
  </div>
}
