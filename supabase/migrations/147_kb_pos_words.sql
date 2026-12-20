-- 147_kb_pos_words.sql (CRM database)
--
-- Ticket 1074 (20 Dec 2026): a venue asked the support chat how to cash up. The chat said
-- "Till functions, then Cash up", because the help notes (kb_docs, built from the features list)
-- said "Where to find it: Till functions". There is no button called that. Cash up is in the cash
-- drawer menu: on the POS order screen, tap the cash drawer button at the top (it shows the
-- drawer's name, for example Drawer 1). The notes also say "till" all through; customers see
-- "POS", never "till".
--
-- This fixes the notes already in the database. supabase/seed/build_kb.py makes the same
-- changes, so a rebuild keeps them. The search words update by themselves (the kb_docs trigger).
-- Safe to run twice.

-- 1. The two notes about the cash drawer menu, written out in full.
update public.kb_docs
   set title = 'Cash drawer menu',
       answer = 'No sale, Pay in, Pay out, Cash drop, Cash up, X report, Gift card and Record waste; every cash movement is recorded. Where to find it: on the POS order screen, tap the cash drawer button at the top (it shows your drawer''s name, for example Drawer 1). Only staff allowed to open the drawer see the button.'
 where title in ('Till functions', 'Cash drawer menu') and source = 'doc';

update public.kb_docs
   set answer = 'Count the cash by note and coin or enter a quick total; it shows the expected amount and any difference, pops the drawer, prints the Z report and signs you out. You can do it in two places. On the POS: on the order screen, tap the cash drawer button at the top (it shows your drawer''s name, for example Drawer 1), then tap Cash up; only staff allowed to open the drawer see the button. In Back Office: Hardware, Cash drawers, then Cash up on that drawer. When every drawer is cashed up, close the day in Back Office, Reports, Close day.'
 where title = 'Cash up' and source = 'doc';

-- 2. Every other "Till functions" is the same menu.
update public.kb_docs
   set answer = regexp_replace(answer, '\mTill functions\M', 'the cash drawer button at the top of the POS order screen', 'g')
 where answer ~ '\mTill functions\M';

-- 3. "till" to "POS" everywhere a customer can read it.
update public.kb_docs
   set title    = regexp_replace(regexp_replace(title,    '\m[Tt]ills\M', 'POS devices', 'g'), '\m[Tt]ill\M', 'POS', 'g'),
       question = regexp_replace(regexp_replace(question, '\m[Tt]ills\M', 'POS devices', 'g'), '\m[Tt]ill\M', 'POS', 'g'),
       answer   = regexp_replace(regexp_replace(answer,   '\m[Tt]ills\M', 'POS devices', 'g'), '\m[Tt]ill\M', 'POS', 'g')
 where title ~ '\m[Tt]ills?\M' or question ~ '\m[Tt]ills?\M' or answer ~ '\m[Tt]ills?\M';

-- Checks: every row should say true.
select 'no Till functions left' as check_name, not exists (select 1 from public.kb_docs where answer ilike '%till functions%') as ok
union all
select 'no till left', not exists (select 1 from public.kb_docs where title ~* '\mtills?\M' or question ~* '\mtills?\M' or answer ~* '\mtills?\M')
union all
select 'cash up says POS and Back Office', exists (select 1 from public.kb_docs where title = 'Cash up' and answer ilike '%cash drawer button at the top%' and answer ilike '%Hardware, Cash drawers%');
