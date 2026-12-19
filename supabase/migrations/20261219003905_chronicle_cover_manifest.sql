-- Read-only manifest; bytes are still deleted exclusively through Storage HTTP.
create function public.lore_cover_paths(eid uuid) returns table(path text)
language sql stable security invoker set search_path = '' as $$
  select o.name from storage.objects o
  join public.army_lore_entries e on e.id::text=split_part(o.name,'/',2)
  where o.bucket_id='chronicle-covers' and e.id=eid and private.can_manage_lore_army(e.army_id)
  order by o.name;
$$;
revoke all on function public.lore_cover_paths(uuid) from public,anon,authenticated;
grant execute on function public.lore_cover_paths(uuid) to authenticated;
