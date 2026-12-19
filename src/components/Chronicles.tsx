import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { LORE_CATEGORIES } from '../lib/chronicles'
import { date } from '../lib/utils'
import { loreCards, loreCoverUrl, loreFilterOptions, type LoreCard, type LoreFilters } from '../services/chronicles'
import { Button } from './ui/button'
import { Badge, Empty, ErrorBox, Field, Loading, Pagination } from './ui/shared'

export const chronicleUrl = (armyId: string, entryId: string) => `/armies/${armyId}/chronicles/${entryId}`
export function ChronicleCover({ path, title }: { path: string; title: string }) {
  const { user } = useAuth()
  const [failed, setFailed] = useState('')
  const query = useQuery({
    queryKey: ['lore', 'cover', path, user?.id || 'anonymous'],
    queryFn: () => loreCoverUrl(path), staleTime: 0, refetchInterval: 45000,
  })
  if (query.error || (query.data && failed === query.data)) return <p className="muted">Cover image unavailable.</p>
  return query.data ? <img className="chronicle-cover" src={query.data} alt={title} loading="lazy" onError={() => setFailed(query.data!)} /> : <Loading />
}
export function ChronicleCards({ entries }: { entries: LoreCard[] }) {
  return <div className="chronicle-grid">{entries.map(entry => <article className="panel chronicle-card" key={entry.id}>
    {entry.cover_image_path && <Link to={chronicleUrl(entry.army_id, entry.id)}><ChronicleCover path={entry.cover_image_path} title={entry.title || 'Untitled draft'} /></Link>}
    <div className="actions"><Badge>{entry.category}</Badge>{entry.status === 'Draft' && <Badge>Draft</Badge>}{entry.visibility !== 'Public' && <small>{entry.visibility}</small>}</div>
    <h3><Link to={chronicleUrl(entry.army_id, entry.id)}>{entry.title || 'Untitled draft'}</Link></h3>
    {entry.subtitle && <p>{entry.subtitle}</p>}
    <small>{entry.status === 'Published' && entry.published_at ? `Published ${date(entry.published_at)}` : `Draft updated ${date(entry.updated_at)}`} · <Link to={`/players/${entry.author_id}`}>{entry.author?.display_name || 'Commander'}</Link></small>
    {entry.army && <Link className="text-link" to={`/armies/${entry.army_id}?tab=chronicles`}>{entry.army.name}</Link>}
    {entry.campaign && entry.campaign_id && <Link className="text-link" to={`/campaigns/${entry.campaign_id}`}>{entry.campaign.name}</Link>}
    {entry.battle && entry.associated_battle_id && <Link className="text-link" to={`/battles/${entry.associated_battle_id}`}>Battle reference: {entry.battle.mission}</Link>}
  </article>)}</div>
}
export function ChronicleArchive({ armyId, canManage }: { armyId: string; canManage: boolean }) {
  const { user } = useAuth()
  const [filters, setFilters] = useState<LoreFilters>({ armyId, page: 0, drafts: false, search: '', category: '', campaignId: '', associationId: '' })
  const query = useQuery({ queryKey: ['lore', 'archive', user?.id || 'anonymous', filters], queryFn: () => loreCards(filters) })
  const options = useQuery({ queryKey: ['lore', 'filters', armyId, !!filters.drafts, user?.id || 'anonymous'], queryFn: () => loreFilterOptions(armyId, !!filters.drafts) })
  const change = (value: Partial<LoreFilters>) => setFilters(current => ({ ...current, ...value, page: 0 }))
  return <section className="chronicle-archive" aria-label="Army Chronicles">
    <header className="page-header"><div><p className="eyebrow">NARRATIVE ARCHIVE</p><h2>Army Chronicles</h2><p className="muted">Fictional in-universe accounts. Writing lore is always optional and never changes game results.</p></div>
      {canManage && <Button asChild><Link to={`/armies/${armyId}/chronicles/new`}><Plus size={16} />New chronicle entry</Link></Button>}
    </header>
    {canManage && <div className="tabs" role="group" aria-label="Chronicle status">
      <Button variant={!filters.drafts ? 'default' : 'ghost'} onClick={() => change({ drafts: false, campaignId: '', associationId: '' })}>Published articles</Button>
      <Button variant={filters.drafts ? 'default' : 'ghost'} onClick={() => change({ drafts: true, campaignId: '', associationId: '' })}>Drafts</Button>
    </div>}
    <div className="form-grid chronicle-filters">
      <Field label="Search chronicles"><input type="search" maxLength={160} value={filters.search} onChange={event => change({ search: event.target.value })} placeholder="Title or introduction…" /></Field>
      <Field label="Chronicle category"><select value={filters.category} onChange={event => change({ category: event.target.value })}><option value="">All categories</option>{LORE_CATEGORIES.map(category => <option key={category}>{category}</option>)}</select></Field>
      <Field label="Chronicle campaign"><select value={filters.campaignId} onChange={event => change({ campaignId: event.target.value })}><option value="">All campaigns</option>{options.data?.campaigns.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></Field>
      <Field label="Chronicle battle"><select value={filters.associationId} onChange={event => change({ associationId: event.target.value })}><option value="">All battles</option>{options.data?.battles.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></Field>
    </div>
    <ErrorBox error={query.error || options.error} />
    {query.isPending ? <Loading /> : !query.error && (query.data?.length ? <ChronicleCards entries={query.data} /> : <Empty>
      <h3>{filters.drafts ? 'No drafts found' : 'No chronicles found'}</h3><p>This army has no visible chronicles matching these filters. Its history can remain unwritten, or begin whenever its commander chooses.</p>
      {canManage && <Button asChild><Link to={`/armies/${armyId}/chronicles/new`}>Create a chronicle entry</Link></Button>}
    </Empty>)}
    <Pagination page={filters.page} count={query.data?.length || 0} onPage={page => setFilters(current => ({ ...current, page }))} />
  </section>
}
export function RelatedChronicles({ battleId }: { battleId: string }) {
  const { user } = useAuth()
  const [page, setPage] = useState(0)
  const query = useQuery({ queryKey: ['lore', 'related', battleId, page, user?.id || 'anonymous'], queryFn: () => loreCards({ battleId, page }) })
  return <section aria-label="Related Army Chronicles"><h2>Related Army Chronicles</h2><p className="muted">Fictional perspectives on this engagement, separate from the tabletop battle report.</p><ErrorBox error={query.error} />
    {query.isPending ? <Loading /> : !query.error && (query.data?.length ? <ChronicleCards entries={query.data} /> : <p className="muted">No published chronicles are visible for this battle. Writing one is never required.</p>)}
    {!!query.data?.length && <Pagination page={page} count={query.data.length} onPage={setPage} />}
  </section>
}
