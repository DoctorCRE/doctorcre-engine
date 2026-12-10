begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

create or replace function invoice_name(value text) returns text
language sql immutable
return lower(translate(regexp_replace(btrim(value), '\s+', ' ', 'g'), U&'\2010\2011\2012\2013\2014\2015\2212', '-------'));

commit;
