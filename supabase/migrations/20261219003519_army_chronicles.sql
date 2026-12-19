create function private.lore_node_count(node jsonb, depth integer default 0) returns integer
language plpgsql immutable set search_path = '' as $$
declare kind text; child jsonb; mark jsonb; attrs jsonb; total integer:=1; child_kind text; seen text[]:='{}';
begin
  if depth>16 or jsonb_typeof(node) is distinct from 'object'
    or node - array['type','content','text','marks','attrs'] <> '{}'::jsonb then
    raise exception 'Invalid chronicle document structure';
  end if;
  kind:=node->>'type'; attrs:=coalesce(node->'attrs','{}'::jsonb);
  if kind is null or kind not in ('doc','paragraph','heading','bulletList','orderedList','listItem','blockquote','text','hardBreak')
    or (kind='doc') is distinct from (depth=0) then raise exception 'Unsupported chronicle node'; end if;
  if jsonb_typeof(attrs) is distinct from 'object' then raise exception 'Invalid chronicle attributes'; end if;
  if kind='heading' then
    if attrs - 'level' <> '{}'::jsonb or (attrs->>'level') not in ('2','3') or attrs->>'level' is null then raise exception 'Invalid heading'; end if;
  elsif kind='orderedList' then
    if attrs - 'start' <> '{}'::jsonb or (attrs ? 'start' and (jsonb_typeof(attrs->'start')<>'number' or (attrs->>'start') !~ '^[0-9]{1,4}$' or (attrs->>'start')::integer<1)) then raise exception 'Invalid list start'; end if;
  elsif attrs<>'{}'::jsonb then raise exception 'Unsupported chronicle attributes';
  end if;
  if kind='text' then
    if jsonb_typeof(node->'text') is distinct from 'string' or length(node->>'text')=0 or node ? 'content' then raise exception 'Invalid chronicle text'; end if;
  elsif node ? 'text' or (kind<>'text' and node ? 'marks') then raise exception 'Unexpected text or marks';
  end if;
  if node ? 'marks' then
    if jsonb_typeof(node->'marks')<>'array' or jsonb_array_length(node->'marks')>3 then raise exception 'Invalid chronicle marks'; end if;
    for mark in select value from jsonb_array_elements(node->'marks') loop
      if jsonb_typeof(mark)<>'object' or mark - array['type','attrs'] <> '{}'::jsonb
        or mark->>'type' is null or mark->>'type' not in ('bold','italic','link') or mark->>'type'=any(seen) then raise exception 'Unsupported chronicle mark'; end if;
      seen:=array_append(seen,mark->>'type');
      if mark->>'type'='link' then
        if jsonb_typeof(mark->'attrs') is distinct from 'object' or (mark->'attrs') - 'href' <> '{}'::jsonb
          or jsonb_typeof(mark->'attrs'->'href') is distinct from 'string'
          or length(mark->'attrs'->>'href')>2048
          or (mark->'attrs'->>'href') !~* '^https?://[^/?#[:space:]@]+([/?#][^[:space:]]*)?$'
          or (mark->'attrs'->>'href') ~ '[[:cntrl:]]' then raise exception 'Only valid HTTP(S) links are allowed'; end if;
      elsif coalesce(mark->'attrs','{}'::jsonb)<>'{}'::jsonb then raise exception 'Unsupported mark attributes';
      end if;
    end loop;
  end if;
  if kind in ('text','hardBreak') then
    if node ? 'content' then raise exception 'Leaf nodes cannot have children'; end if;
  else
    if node ? 'content' and jsonb_typeof(node->'content')<>'array' then raise exception 'Invalid chronicle children'; end if;
    if kind in ('doc','bulletList','orderedList','listItem','blockquote') and coalesce(jsonb_array_length(node->'content'),0)=0 then raise exception 'Missing chronicle blocks'; end if;
    if kind='listItem' and node->'content'->0->>'type' is distinct from 'paragraph' then raise exception 'List items must begin with a paragraph'; end if;
    for child in select value from jsonb_array_elements(coalesce(node->'content','[]'::jsonb)) loop
      child_kind:=child->>'type';
      if (kind in ('paragraph','heading') and child_kind not in ('text','hardBreak'))
        or (kind in ('bulletList','orderedList') and child_kind<>'listItem')
        or (kind in ('doc','listItem','blockquote') and child_kind not in ('paragraph','heading','bulletList','orderedList','blockquote')) then raise exception 'Invalid nesting in chronicle'; end if;
      total:=total+private.lore_node_count(child,depth+1);
      if total>5000 then raise exception 'Chronicle has too many nodes'; end if;
    end loop;
  end if;
  return total;
end;
$$;
create function private.lore_text(node jsonb) returns text
language plpgsql immutable set search_path = '' as $$
declare child jsonb; output text:='';
begin
  if node->>'type'='text' then return node->>'text'; end if;
  for child in select value from jsonb_array_elements(coalesce(node->'content','[]'::jsonb)) loop
    output:=output || private.lore_text(child) || ' ';
  end loop;
  return output;
end;
$$;
create function private.can_manage_lore_army(aid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (private.is_global_admin() or exists(select 1 from public.armies where id=aid and owner_id=auth.uid()));
$$;
create function private.lore_campaign_eligible(aid uuid,cid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.campaign_armies where army_id=aid and campaign_id=cid)
    or exists(select 1 from public.battle_participants p join public.battles b on b.id=p.battle_id where p.army_id=aid and b.campaign_id=cid);
$$;

create table public.army_lore_entries (
  id uuid primary key default gen_random_uuid(),
  army_id uuid not null references public.armies(id) on delete restrict,
  author_id uuid not null default auth.uid() references public.profiles(id),
  title text not null default '' check (length(title)<=160),
  subtitle text not null default '' check (length(subtitle)<=500),
  content jsonb not null,
  content_version integer not null default 1 check(content_version=1),
  category text not null default 'Other' check(category in ('Army History','Battle Chronicle','Character Biography','Military Dispatch','Campaign History','Personal Account','Other')),
  cover_image_path text unique,
  campaign_id uuid references public.campaigns(id) on delete restrict,
  associated_battle_id uuid references public.battles(id) on delete set null,
  visibility text not null default 'Private' check(visibility in ('Public','Campaign Members','Private')),
  status text not null default 'Draft' check(status in ('Draft','Published')),
  revision integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  check (visibility<>'Campaign Members' or campaign_id is not null),
  check (status<>'Published' or (length(trim(title))>0 and published_at is not null))
);
create index lore_army_publication_idx on public.army_lore_entries(army_id,status,published_at desc,id);
create index lore_campaign_idx on public.army_lore_entries(campaign_id);
create index lore_battle_idx on public.army_lore_entries(associated_battle_id);
create index lore_author_idx on public.army_lore_entries(author_id);
alter table public.army_lore_entries enable row level security;
revoke all on public.army_lore_entries from public,anon,authenticated;
grant select on public.army_lore_entries to anon,authenticated;
create policy lore_read on public.army_lore_entries for select using(
  private.can_manage_lore_army(army_id) or (
    status='Published' and exists(select 1 from public.armies a where a.id=army_id) and (
      visibility='Public' or (visibility='Campaign Members' and private.is_member(campaign_id))
    )
    and (campaign_id is null or private.can_read_campaign(campaign_id))
    and (associated_battle_id is null or private.can_read_battle(associated_battle_id))
  )
);

create function private.can_manage_lore_path(path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.army_lore_entries e where e.id::text=split_part(path,'/',2) and private.can_manage_lore_army(e.army_id));
$$;
create function private.lore_cover_referenced(path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.army_lore_entries where cover_image_path=path);
$$;

create function public.save_lore_entry(aid uuid,data jsonb,eid uuid default null,expected_revision integer default null)
returns public.army_lore_entries
language plpgsql security definer set search_path = '' as $$
declare previous public.army_lore_entries; saved public.army_lore_entries; doc jsonb; bid uuid; cid uuid; battle_campaign uuid; publication timestamptz;
begin
  if not private.can_manage_lore_army(aid) then raise exception 'Army owner or global administrator required'; end if;
  if jsonb_typeof(data) is distinct from 'object' or data - array['title','subtitle','content','category','campaign_id','associated_battle_id','visibility','status'] <> '{}'::jsonb then raise exception 'Unsupported chronicle fields'; end if;
  if eid is not null then
    select * into previous from public.army_lore_entries where id=eid for update;
    if not found or previous.army_id<>aid then raise exception 'Chronicle not found'; end if;
    if expected_revision is distinct from previous.revision then raise exception 'Chronicle changed. Reload before saving'; end if;
  end if;
  doc:=coalesce(data->'content','{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb);
  if octet_length(doc::text)>200000 then raise exception 'Chronicle content exceeds 200 KB'; end if;
  perform private.lore_node_count(doc);
  if coalesce(data->>'status','Draft')='Published' and (length(trim(coalesce(data->>'title','')))=0 or private.lore_text(doc) !~ '[^[:space:]]') then raise exception 'A title and article text are required to publish'; end if;
  bid:=nullif(data->>'associated_battle_id','')::uuid;
  cid:=nullif(data->>'campaign_id','')::uuid;
  if eid is null or bid is distinct from previous.associated_battle_id or cid is distinct from previous.campaign_id then
    if bid is not null then
      select campaign_id into battle_campaign from public.battles where id=bid and private.can_read_battle(id) for key share;
      if not found or not private.lore_campaign_eligible(aid,battle_campaign) then raise exception 'Battle is not eligible for this army or is not accessible'; end if;
      if cid is not null and cid<>battle_campaign then raise exception 'Battle and campaign do not match'; end if;
      cid:=battle_campaign;
    end if;
    if cid is not null and (not private.can_read_campaign(cid) or not private.lore_campaign_eligible(aid,cid)) then raise exception 'Campaign is not eligible for this army or is not accessible'; end if;
  end if;
  publication:=previous.published_at;
  if data->>'status'='Published' then publication:=coalesce(publication,now()); end if;
  if eid is null then
    insert into public.army_lore_entries(army_id,author_id,title,subtitle,content,category,campaign_id,associated_battle_id,visibility,status,published_at)
    values(aid,auth.uid(),trim(coalesce(data->>'title','')),coalesce(data->>'subtitle',''),doc,coalesce(data->>'category','Other'),cid,bid,coalesce(data->>'visibility','Private'),coalesce(data->>'status','Draft'),publication) returning * into saved;
  else
    update public.army_lore_entries set title=trim(coalesce(data->>'title','')),subtitle=coalesce(data->>'subtitle',''),content=doc,category=coalesce(data->>'category','Other'),
      campaign_id=cid,associated_battle_id=bid,visibility=coalesce(data->>'visibility','Private'),status=coalesce(data->>'status','Draft'),
      published_at=publication,updated_at=now(),revision=revision+1 where id=eid returning * into saved;
  end if;
  return saved;
end;
$$;
create function public.set_lore_cover(eid uuid,expected_revision integer,path text default null)
returns public.army_lore_entries
language plpgsql security definer set search_path = '' as $$
declare entry public.army_lore_entries;
begin
  select * into entry from public.army_lore_entries where id=eid for update;
  if not found or not private.can_manage_lore_army(entry.army_id) then raise exception 'Army owner or global administrator required'; end if;
  if expected_revision is distinct from entry.revision then raise exception 'Chronicle changed. Reload before changing its cover'; end if;
  if path is not null then
    if path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}[.](jpg|png|webp)$'
      or split_part(path,'/',1)<>auth.uid()::text or split_part(path,'/',2)<>eid::text
      or not exists(select 1 from storage.objects where bucket_id='chronicle-covers' and name=path) then raise exception 'Invalid chronicle cover'; end if;
  elsif entry.cover_image_path is not null and exists(select 1 from storage.objects where bucket_id='chronicle-covers' and name=entry.cover_image_path) then
    raise exception 'Remove the cover through Storage before unlinking it';
  end if;
  update public.army_lore_entries set cover_image_path=path,updated_at=now(),revision=revision+1 where id=eid returning * into entry;
  return entry;
end;
$$;
create function public.delete_lore_entry(eid uuid,expected_revision integer) returns void
language plpgsql security definer set search_path = '' as $$
declare entry public.army_lore_entries;
begin
  select * into entry from public.army_lore_entries where id=eid for update;
  if not found or not private.can_manage_lore_army(entry.army_id) then raise exception 'Army owner or global administrator required'; end if;
  if expected_revision is distinct from entry.revision then raise exception 'Chronicle changed. Reload before deleting'; end if;
  if exists(select 1 from storage.objects where bucket_id='chronicle-covers' and split_part(name,'/',2)=eid::text) then raise exception 'Remove chronicle cover files through Storage before deleting'; end if;
  delete from public.army_lore_entries where id=eid;
end;
$$;
create function public.lore_campaign_options(aid uuid)
returns table(id uuid,name text,status text)
language sql stable security invoker set search_path = '' as $$
  select c.id,c.name,c.status from public.campaigns c
  where private.can_manage_lore_army(aid) and private.lore_campaign_eligible(aid,c.id)
  order by c.name,c.id;
$$;
create function public.lore_battle_options(aid uuid,campaign_filter uuid default null,page_offset integer default 0)
returns table(id uuid,mission text,battle_date date,campaign_id uuid,campaign_name text,commanders text,result text,involves_army boolean)
language sql stable security invoker set search_path = '' as $$
  select b.id,b.mission,b.battle_date,b.campaign_id,c.name,
    (select string_agg(p.display_name,', ' order by p.display_name,p.id) from public.battle_participants bp join public.profiles p on p.id=bp.player_id where bp.battle_id=b.id and bp.army_id<>aid),
    (select bp.result from public.battle_participants bp where bp.battle_id=b.id and bp.army_id=aid limit 1),
    exists(select 1 from public.battle_participants bp where bp.battle_id=b.id and bp.army_id=aid) as involves_army
  from public.battles b join public.campaigns c on c.id=b.campaign_id
  where private.can_manage_lore_army(aid) and private.lore_campaign_eligible(aid,b.campaign_id)
    and (campaign_filter is null or b.campaign_id=campaign_filter)
  order by involves_army desc,b.battle_date desc,b.id
  limit 25 offset greatest(0,least(page_offset,1000000));
$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('chronicle-covers','chronicle-covers',false,8388608,array['image/jpeg','image/png','image/webp']);
create policy lore_cover_read on storage.objects for select using(
  bucket_id='chronicle-covers' and (
    exists(select 1 from public.army_lore_entries e where e.cover_image_path=storage.objects.name)
    or private.can_manage_lore_path(name)
    or (split_part(name,'/',1)=(select auth.uid())::text and not private.lore_cover_referenced(name))
  )
);
create policy lore_cover_upload on storage.objects for insert to authenticated with check(
  bucket_id='chronicle-covers' and split_part(name,'/',1)=(select auth.uid())::text
  and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}[.](jpg|png|webp)$'
  and private.can_manage_lore_path(name)
);
create policy lore_cover_remove on storage.objects for delete to authenticated using(
  bucket_id='chronicle-covers' and (private.can_manage_lore_path(name)
    or (split_part(name,'/',1)=(select auth.uid())::text and not private.lore_cover_referenced(name)))
);
revoke all on function private.lore_node_count(jsonb,integer),private.lore_text(jsonb),
  private.can_manage_lore_army(uuid),private.lore_campaign_eligible(uuid,uuid),
  private.can_manage_lore_path(text),private.lore_cover_referenced(text) from public,anon,authenticated;
grant execute on function private.lore_campaign_eligible(uuid,uuid) to authenticated;
grant execute on function private.can_manage_lore_army(uuid),
  private.can_manage_lore_path(text),private.lore_cover_referenced(text) to anon,authenticated;
revoke all on function public.save_lore_entry(uuid,jsonb,uuid,integer),public.set_lore_cover(uuid,integer,text),
  public.delete_lore_entry(uuid,integer),public.lore_campaign_options(uuid),public.lore_battle_options(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.save_lore_entry(uuid,jsonb,uuid,integer),public.set_lore_cover(uuid,integer,text),
  public.delete_lore_entry(uuid,integer),public.lore_campaign_options(uuid),public.lore_battle_options(uuid,uuid,integer) to authenticated;
