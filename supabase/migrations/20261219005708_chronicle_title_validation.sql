alter table public.army_lore_entries add constraint lore_published_title_nonblank
  check(status<>'Published' or title ~ '[^[:space:]]');
