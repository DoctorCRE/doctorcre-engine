insert into next.job (slug, label)
values ('outlook-outbox', 'Outlook reply delivery'), ('deal_watch', 'Deal watch updates')
on conflict (slug) do nothing;
