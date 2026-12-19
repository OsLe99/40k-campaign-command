-- Run the complete file administratively. No fixtures survive rollback.
-- Storage HTTP bytes/MIME/deletion are not verified by SQL; do not bypass its SQL delete guard.
begin;
set local statement_timeout='30s';
set local plpgsql.check_asserts=on;
do $$
declare p1 uuid:=gen_random_uuid(); p2 uuid:=gen_random_uuid(); p3 uuid:=gen_random_uuid();
  a1 uuid:=gen_random_uuid(); a2 uuid:=gen_random_uuid(); cid uuid:=gen_random_uuid(); bid uuid:=gen_random_uuid();
begin
  perform set_config('test.lore_owner',p1::text,true);
  perform set_config('test.lore_member',p2::text,true);
  perform set_config('test.lore_outsider',p3::text,true);
  perform set_config('test.lore_army',a1::text,true);
  perform set_config('test.lore_campaign',cid::text,true);
  perform set_config('test.lore_battle',bid::text,true);
  insert into auth.users(id) values(p1),(p2),(p3);
  insert into public.armies(id,name,faction,owner_id) values(a1,'Chronicle verification','Test',p1),(a2,'Chronicle verification','Test',p2);
  insert into public.campaigns(id,name,created_by,is_published,status) values(cid,'Chronicle verification',p1,false,'Active');
  insert into public.campaign_members(campaign_id,player_id,role) values(cid,p1,'CampaignAdmin'),(cid,p2,'Member');
  insert into public.campaign_armies values(cid,a1),(cid,a2);
  insert into public.battles(id,campaign_id,mission,battle_date,status,submitted_by) values(bid,cid,'Actual game','2026-12-19','Confirmed',p1);
  insert into public.battle_participants(battle_id,player_id,army_id,result) values(bid,p1,a1,'Win'),(bid,p2,a2,'Loss');
  perform set_config('test.lore_game_before',(select to_jsonb(b)::text from public.battles b where id=bid),true);
  assert not has_table_privilege('authenticated','public.army_lore_entries','UPDATE'), 'Direct article updates permitted';
  assert not has_table_privilege('authenticated','public.army_lore_entries','DELETE'), 'Direct article deletion permitted';
end;
$$;
set local role authenticated;
do $$
declare e public.army_lore_entries; body jsonb:='{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Fictional archive"}]}]}'; path text;
begin
  perform set_config('request.jwt.claim.sub',current_setting('test.lore_owner'),true);
  select * into e from public.save_lore_entry(current_setting('test.lore_army')::uuid,jsonb_build_object('title','Private draft','content',body));
  perform set_config('test.lore_draft',e.id::text,true);
  assert e.status='Draft' and e.visibility='Private' and e.author_id=auth.uid(), 'Incorrect draft defaults';
  path:=auth.uid()::text || '/' || e.id::text || '/' || gen_random_uuid()::text || '.png';
  perform set_config('test.lore_cover',path,true);
  insert into storage.objects(bucket_id,name) values('chronicle-covers',path);
  perform public.set_lore_cover(e.id,e.revision,path);
  assert exists(select 1 from public.lore_cover_paths(e.id)), 'Manager cannot enumerate staged cover';
  perform public.save_lore_entry(current_setting('test.lore_army')::uuid,jsonb_build_object('title','Public history','content',body,'status','Published','visibility','Public'));
  perform public.save_lore_entry(current_setting('test.lore_army')::uuid,jsonb_build_object('title','Members history','content',body,'status','Published','visibility','Campaign Members','campaign_id',current_setting('test.lore_campaign')));
  select * into e from public.save_lore_entry(current_setting('test.lore_army')::uuid,jsonb_build_object('title','Private engagement','content',body,'status','Published','visibility','Public','associated_battle_id',current_setting('test.lore_battle')));
  assert e.campaign_id=current_setting('test.lore_campaign')::uuid, 'Battle context was not retained';
  begin
    perform public.save_lore_entry(current_setting('test.lore_army')::uuid,jsonb_build_object('title','Forged','content',body,'author_id',current_setting('test.lore_member')));
    raise exception 'Forged author was accepted';
  exception when raise_exception then assert sqlerrm like '%Unsupported chronicle fields%', 'Author binding failed'; end;
end;
$$;
set local role anon;
do $$
begin
  perform set_config('request.jwt.claim.sub','',true);
  assert (select count(*)=1 from public.army_lore_entries where army_id=current_setting('test.lore_army')::uuid), 'Anonymous article visibility leaked drafts/private references';
  assert not exists(select 1 from storage.objects where bucket_id='chronicle-covers' and name=current_setting('test.lore_cover')), 'Draft cover leaked';
end;
$$;
set local role authenticated;
do $$
begin
  perform set_config('request.jwt.claim.sub',current_setting('test.lore_member'),true);
  assert (select count(*)=3 from public.army_lore_entries where army_id=current_setting('test.lore_army')::uuid), 'Member article visibility incorrect';
  assert not exists(select 1 from public.lore_cover_paths(current_setting('test.lore_draft')::uuid)), 'Non-manager cover manifest leaked';
  begin
    perform public.save_lore_entry(current_setting('test.lore_army')::uuid,'{}'::jsonb);
    raise exception 'Member could edit another army';
  exception when raise_exception then assert sqlerrm like '%Army owner or global administrator required%', 'Member edit authorization failed'; end;
  perform set_config('request.jwt.claim.sub',current_setting('test.lore_outsider'),true);
  assert (select count(*)=1 from public.army_lore_entries where army_id=current_setting('test.lore_army')::uuid), 'Outsider received private articles';
end;
$$;
reset role;
insert into public.global_admins(player_id) values(current_setting('test.lore_outsider')::uuid);
set local role authenticated;
do $$
begin
  perform set_config('request.jwt.claim.sub',current_setting('test.lore_outsider'),true);
  assert (select count(*)=4 from public.army_lore_entries where army_id=current_setting('test.lore_army')::uuid), 'Global admin cannot manage articles';
  assert exists(select 1 from storage.objects where bucket_id='chronicle-covers' and name=current_setting('test.lore_cover')), 'Global admin cannot manage covers';
end;
$$;
reset role;
do $$
begin
  assert (select to_jsonb(b)::text=current_setting('test.lore_game_before') from public.battles b where id=current_setting('test.lore_battle')::uuid), 'Chronicles changed actual game data';
  update public.campaign_members set is_active=false where campaign_id=current_setting('test.lore_campaign')::uuid and player_id=current_setting('test.lore_member')::uuid;
end;
$$;
set local role authenticated;
do $$
begin
  perform set_config('request.jwt.claim.sub',current_setting('test.lore_member'),true);
  assert (select count(*)=1 from public.army_lore_entries where army_id=current_setting('test.lore_army')::uuid), 'Inactive member retained restricted access';
end;
$$;
reset role;
rollback;
select 'PASS: private drafts/covers, public/member/private-reference isolation, author binding, owner/global management, immutable game data, and membership revocation; fixtures rolled back.' as result;
