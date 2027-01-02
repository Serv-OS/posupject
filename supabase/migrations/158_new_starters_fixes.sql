-- 158: New starters, fixes from the review (1 Jan 2027). Needs 157. Safe to run twice.
-- Approving takes pay, bank and identity from the signed form in the database,
-- never from the screen. A screen that is out of date is refused.

-- Goes up by one every time a form or its files change.
alter table public.wf_onboarding add column if not exists rev integer not null default 0;
create or replace function public.wf_onboarding_bump() returns trigger language plpgsql as $$ begin new.rev := old.rev + 1; return new; end $$;
drop trigger if exists wf_onboarding_bump on public.wf_onboarding;
create trigger wf_onboarding_bump before update on public.wf_onboarding for each row execute function public.wf_onboarding_bump();

-- ── Files: nothing that has been checked can be taken away ───────────────────
create or replace function public.my_file_can_go(p_path text) returns boolean language sql stable security definer set search_path = public as $$
  select my_onboarding_is_open() and split_part(p_path, '/', 1) = auth.uid()::text
     and not exists (select 1 from wf_documents d join wf_onboarding o on o.id = d.onboarding_id where d.file_url = p_path and (d.status = 'approved' or o.status <> 'inProgress'))
$$;
drop policy if exists wf_documents_remove on storage.objects;
create policy wf_documents_remove on storage.objects for delete to authenticated using (bucket_id = 'wf-documents' and (can_see_pay() or my_file_can_go(name)));

-- ── The new starter's side ───────────────────────────────────────────────────
create or replace function public.my_onboarding_save(p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case(); ok jsonb; recheck boolean;
begin
  if jsonb_typeof(p) <> 'object' or length(p::text) > 20000 then raise exception 'That is too much text.'; end if;
  select coalesce(jsonb_object_agg(key, value), '{}') into ok from jsonb_each(p) where key = any (array['terms_ok','terms_note','first_names','last_name','dob','gender','address','postcode',
    'mobile','ni_number','no_ni','ec_name','ec_phone','ec_relationship','has_p45','p45_left','p45_code','p45_month1','p45_pay','p45_tax','other_job','has_pension','since_april',
    'has_loan','loan_stop','loans','bank_account_name','sort_code','account_number','british','id_kind','share_code','declared']);
  if exists (select 1 from jsonb_each(ok) where key <> 'loans' and jsonb_typeof(value) in ('object','array'))
     or (ok ? 'loans' and jsonb_typeof(ok->'loans') not in ('array','null'))
     or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(ok->'loans') = 'array' then ok->'loans' else '[]' end) l where jsonb_typeof(l) <> 'object') then
    raise exception 'That answer did not arrive properly. Try again.'; end if;
  -- The right to work check was of this person, as they were then.
  select exists (select 1 from jsonb_each(ok) where key in ('first_names','last_name','dob','british','share_code') and value is distinct from o.answers->key) into recheck;
  update wf_onboarding set answers = o.answers || ok, updated_at = now(), meta = case when recheck then meta - 'rtw' else meta end,
    steps = onboarding_step(case when recheck then onboarding_step(steps, 'rtw', false) else steps end, 'bank', coalesce((o.answers || ok)->>'sort_code','') <> '' and coalesce((o.answers || ok)->>'account_number','') <> '') where id = o.id;
end $$;

create or replace function public.my_onboarding_doc(p_type text, p_path text, p_name text) returns uuid language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case(); r uuid;
begin
  if p_type not in ('RTW','p45') then raise exception 'That is not a file you can add.'; end if;
  if p_path not like auth.uid()::text || '/%' or p_path like '%..%' or not exists (select 1 from storage.objects where bucket_id = 'wf-documents' and name = p_path) then
    raise exception 'That file did not arrive. Add it again.'; end if;
  if (select count(*) from wf_documents where onboarding_id = o.id) >= 12 then raise exception 'That is the most files you can add. Remove one first.'; end if;
  insert into wf_documents (user_id, onboarding_id, type, name, file_url) values (auth.uid(), o.id, p_type, left(p_name, 120), p_path) returning id into r;
  update wf_onboarding set updated_at = now(), meta = case when p_type = 'RTW' then meta - 'rtw' else meta end, steps = case when p_type = 'RTW' then onboarding_step(steps, 'rtw', false) else steps end where id = o.id;
  return r;
end $$;
create or replace function public.my_onboarding_doc_remove(p_doc uuid) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case();
begin
  delete from wf_documents where id = p_doc and onboarding_id = o.id and status = 'pending';
  if not found then raise exception 'That file has been checked, so it stays. Add another one if it is wrong.'; end if;
  update wf_onboarding set updated_at = now() where id = o.id;
end $$;

-- As with the contract, they accept the words that were on their screen.
drop function if exists public.my_onboarding_accept();
create or replace function public.my_onboarding_accept(p_seen text) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case();
begin
  if coalesce(o.meta->>'offerText','') = '' or o.meta ? 'offerAccepted' then return; end if;
  if o.meta->>'offerText' is distinct from p_seen then raise exception 'The offer has changed since you opened it. Read it again, then accept.'; end if;
  update wf_onboarding set meta = meta || jsonb_build_object('offerAccepted', jsonb_build_object('acceptedAt', now(), 'ip', onboarding_ip(), 'via', 'login')), steps = onboarding_step(steps, 'offer', true), updated_at = now() where id = o.id;
end $$;

create or replace function public.my_onboarding_submit() returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case(); k text;
begin
  foreach k in array array['terms_ok','first_names','last_name','dob','gender','address','postcode','ec_name','ec_phone','bank_account_name','sort_code','account_number'] loop
    if trim(coalesce(o.answers->>k,'')) = '' then raise exception 'Something is missing. Go back and check your answers.'; end if;
  end loop;
  if o.answers->>'sort_code' !~ '^\d{6}$' or o.answers->>'account_number' !~ '^\d{8}$' then raise exception 'Check the sort code and account number.'; end if;
  if o.answers->>'dob' !~ '^\d{4}-\d{2}-\d{2}$' or o.answers->>'gender' not in ('M','F') then raise exception 'Something is missing. Go back and check your answers.'; end if;
  if coalesce(o.answers->>'declared','') <> 'true' then raise exception 'Confirm your answers are right first.'; end if;
  if coalesce(o.answers->>'share_code','') = '' and not exists (select 1 from wf_documents where onboarding_id = o.id and type = 'RTW') then raise exception 'Add your ID or your share code first.'; end if;
  if coalesce(o.meta->>'offerText','') <> '' and not o.meta ? 'offerAccepted' then raise exception 'Accept the offer first.'; end if;
  if not o.meta ? 'signature' then raise exception 'Sign the contract first.'; end if;
  update wf_onboarding set status = 'submitted', meta = (meta - 'note') || jsonb_build_object('submittedAt', now()), updated_at = now() where id = o.id;
  perform tell_payroll('New starter form finished', 'Check it in Payroll, People.');
end $$;

-- A second change is added to the one that is waiting, it does not replace it.
create or replace function public.my_details_ask(p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare ok jsonb; k text;
begin
  if not exists (select 1 from payroll_people where user_id = auth.uid()) then raise exception 'You are not on the payroll yet.'; end if;
  select jsonb_object_agg(key, value) into ok from jsonb_each(p) where key = any (array['address','postcode','mobile','emergency_contact','bank_account_name','sort_code','account_number']);
  if ok is null or length(ok::text) > 4000 then raise exception 'There is nothing to change.'; end if;
  if ok ?| array['sort_code','account_number','bank_account_name'] and not (coalesce(ok->>'sort_code','') ~ '^\d{6}$' and coalesce(ok->>'account_number','') ~ '^\d{8}$') then raise exception 'Check the sort code and account number.'; end if;
  if ok ?| array['sort_code','account_number','bank_account_name'] and trim(coalesce(ok->>'bank_account_name','')) = '' then raise exception 'Add the name on the account.'; end if;
  if ok ?| array['address','postcode'] and (trim(coalesce(ok->>'address','')) = '' or trim(coalesce(ok->>'postcode','')) = '') then raise exception 'Add the whole address.'; end if;
  if ok ? 'mobile' and trim(coalesce(ok->>'mobile','')) = '' then raise exception 'Add your mobile number.'; end if;
  if ok ? 'emergency_contact' and (jsonb_typeof(ok->'emergency_contact') <> 'object' or trim(coalesce(ok->'emergency_contact'->>'name','')) = '' or trim(coalesce(ok->'emergency_contact'->>'phone','')) = '') then raise exception 'Add a name and a phone number for your emergency contact.'; end if;
  insert into wf_detail_changes (user_id, what) values (auth.uid(), ok)
    on conflict (user_id) where status = 'waiting' do update set what = wf_detail_changes.what || excluded.what, created_at = now();
  perform tell_payroll('A change to check', 'Say yes or no in Payroll, People.');
end $$;

-- ── The payroll side ─────────────────────────────────────────────────────────
-- p: {user_id, case_id, rev, terms, contractName, contractBody, contractText, offerText}
create or replace function public.onboarding_start(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare o wf_onboarding; u uuid := (p->>'user_id')::uuid; m jsonb := jsonb_build_object('terms', p->'terms', 'contractName', p->'contractName', 'contractBody', p->'contractBody', 'contractText', p->'contractText', 'offerText', p->'offerText'); r uuid;
  new_words boolean; new_offer boolean; new_terms boolean;
begin
  perform payroll_check();
  if coalesce(p->>'contractText','') = '' then raise exception 'Pick a contract first.'; end if;
  if coalesce(p->'terms'->>'start_date','') = '' then raise exception 'Add the start date first.'; end if;
  if coalesce(p->>'case_id','') = '' then
    if exists (select 1 from wf_onboarding where user_id = u and status <> 'complete') then raise exception 'They already have a form open. Load the page again.'; end if;
    insert into wf_onboarding (user_id, role_key, first_shift_date, meta, steps, created_by) values (u, p->'terms'->>'job_title', (p->'terms'->>'start_date')::date, m,
      case when coalesce(p->>'offerText','') = '' then '[]'::jsonb else onboarding_step('[]', 'offer', false) end || onboarding_step('[]', 'rtw', false) || onboarding_step('[]', 'contract', false) || onboarding_step('[]', 'bank', false), auth.uid()) returning id into r;
    insert into notifications (recipient_id, actor_id, type, title, body, entity_type, emailed_at) select u, auth.uid(), 'system', 'Your new starter form', 'Fill it in under My pay. It takes a few minutes.', 'my_pay', now() where u <> auth.uid();
    insert into payroll_log (actor_id, about_id, what) values (auth.uid(), u, 'Started a new starter form');
    return r;
  end if;
  o := onboarding_case((p->>'case_id')::uuid);
  if o.user_id <> u or o.rev is distinct from (p->>'rev')::int then raise exception 'This form changed since you opened it. Load the page again and look first.'; end if;
  new_words := o.meta->>'contractText' is distinct from p->>'contractText'; new_offer := coalesce(o.meta->>'offerText','') is distinct from coalesce(p->>'offerText','');
  new_terms := o.meta->'terms' is distinct from p->'terms';
  if not (new_words or new_offer or new_terms) then raise exception 'Nothing has changed.'; end if;
  -- New words need a new signature, a new offer a new yes, and a new job needs "is this right?" again.
  update wf_onboarding set role_key = p->'terms'->>'job_title', first_shift_date = (p->'terms'->>'start_date')::date, updated_at = now(), status = 'inProgress',
    answers = answers - 'terms_ok' - 'terms_note' - 'declared',
    meta = (meta - case when new_words then 'signature' else '' end - case when new_offer then 'offerAccepted' else '' end) || m
      || case when o.answers <> '{}'::jsonb then jsonb_build_object('note', 'The job details or contract changed. Check them, then finish the form again.') else '{}'::jsonb end,
    steps = case when new_words then onboarding_step(steps, 'contract', false) else steps end where id = o.id;
  insert into payroll_log (actor_id, about_id, what) values (auth.uid(), u, 'Changed the terms on a new starter form');
  return o.id;
end $$;

drop function if exists public.onboarding_rtw(uuid, jsonb);
create or replace function public.onboarding_rtw(p_id uuid, p jsonb, p_rev integer) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := onboarding_case(p_id);
begin
  if o.rev is distinct from p_rev then raise exception 'This form changed since you opened it. Load the page again and look first.'; end if;
  if coalesce(p->>'method','') not in ('photo','original','share_code','service') then raise exception 'Say how you checked it.'; end if;
  if coalesce(p->>'checkedOn','') = '' or (p->>'checkedOn')::date > current_date then raise exception 'Add the day you checked it. It cannot be in the future.'; end if;
  if coalesce(p->>'expires','') <> '' and (p->>'expires')::date < current_date then raise exception 'That permission has run out, so they cannot work in the UK on it.'; end if;
  if p->>'method' = 'share_code' and not exists (select 1 from wf_documents where onboarding_id = o.id and type = 'visaCheck') then raise exception 'Add the page GOV.UK gave you first. You have to keep a copy.'; end if;
  if p->>'method' in ('photo','original') and not exists (select 1 from wf_documents where onboarding_id = o.id and type = 'RTW') then raise exception 'There is no copy of the ID. You have to keep one.'; end if;
  if p->>'method' = 'service' and not exists (select 1 from wf_documents where onboarding_id = o.id and type in ('RTW','visaCheck')) then raise exception 'There is no copy of the ID. You have to keep one.'; end if;
  update wf_onboarding set meta = meta || jsonb_build_object('rtw', jsonb_build_object('status', 'valid', 'method', p->>'method', 'checkedOn', p->>'checkedOn', 'expires', nullif(p->>'expires',''), 'checkedBy', auth.uid(), 'recordedAt', now())),
    steps = onboarding_step(steps, 'rtw', true), updated_at = now() where id = o.id;
  update wf_documents set status = 'approved', verified_by = auth.uid(), verified_at = now(), expiry = nullif(p->>'expires','')::date where onboarding_id = o.id and type in ('RTW','visaCheck','shareCode');
  insert into payroll_log (actor_id, about_id, what) values (auth.uid(), o.user_id, 'Recorded the right to work check');
end $$;

create or replace function public.onboarding_doc_add(p_id uuid, p_type text, p_path text, p_name text) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := onboarding_case(p_id);
begin
  if p_path not like o.user_id::text || '/%' or not exists (select 1 from storage.objects where bucket_id = 'wf-documents' and name = p_path) then raise exception 'That file did not arrive. Add it again.'; end if;
  insert into wf_documents (user_id, onboarding_id, type, name, file_url) values (o.user_id, o.id, p_type, left(p_name,120), p_path);
  update wf_onboarding set updated_at = now() where id = o.id;
end $$;

-- p_tax holds only what was worked out from the answers: tax code, statement,
-- P45 totals, student loan and National Insurance letter. Someone already being
-- paid keeps the ones they have.
drop function if exists public.onboarding_approve(uuid, jsonb);
create or replace function public.onboarding_approve(p_id uuid, p_tax jsonb, p_rev integer) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := onboarding_case(p_id); a jsonb := o.answers; t jsonb := o.meta->'terms'; hourly boolean := o.meta->'terms'->>'pay_type' = 'hourly'; tax jsonb := '{}'; ni text := nullif(o.answers->>'ni_number','');
begin
  if o.status <> 'submitted' then raise exception 'They have not finished the form yet.'; end if;
  if o.rev is distinct from p_rev then raise exception 'This form changed since you opened it. Load the page again and look first.'; end if;
  if o.user_id = auth.uid() and coalesce((select role from profiles where id = auth.uid()),'') <> 'owner' then raise exception 'Someone else has to approve your own form.'; end if;
  if not o.meta ? 'signature' then raise exception 'The contract is not signed yet.'; end if;
  if not o.meta ? 'rtw' then raise exception 'Record the right to work check first.'; end if;
  if not exists (select 1 from payroll_people where user_id = o.user_id and active and (leave_on is null or leave_on >= current_date)) then
    select coalesce(jsonb_object_agg(key, value), '{}') into tax from jsonb_each(p_tax) where key in ('tax_code','starter','starter_code','p45_pay','p45_tax','p45_year','student_loan','postgrad_loan','ni_letter');
    if coalesce(tax->>'tax_code','') = '' or coalesce(tax->>'starter','') = '' then raise exception 'The tax code is missing.'; end if;
    tax := tax || jsonb_build_object('ni_number', ni);
  elsif ni is not null then tax := jsonb_build_object('ni_number', ni);
  end if;
  perform payroll_person_save(tax || jsonb_build_object('user_id', o.user_id, 'active', true, 'leave_on', null, 'legal_name', trim(a->>'first_names') || ' ' || trim(a->>'last_name'), 'first_names', a->>'first_names', 'last_name', a->>'last_name',
    'dob', a->>'dob', 'gender', a->>'gender', 'address', a->>'address', 'postcode', a->>'postcode', 'emergency_contact', jsonb_build_object('name', a->>'ec_name', 'phone', a->>'ec_phone', 'relationship', coalesce(a->>'ec_relationship','')),
    'bank_account_name', a->>'bank_account_name', 'sort_code', a->>'sort_code', 'account_number', a->>'account_number', 'right_to_work', o.meta->'rtw')
   || jsonb_build_object('job_title', t->>'job_title', 'pay_type', t->>'pay_type', 'annual_salary', case when hourly then null else nullif(t->>'annual_salary','')::numeric end, 'hourly_rate', case when hourly then nullif(t->>'hourly_rate','')::numeric end,
    'weekly_hours', (t->>'weekly_hours')::numeric, 'hours_vary', coalesce((t->>'hours_vary')::boolean, false), 'full_sick_days', coalesce(nullif(t->>'full_sick_days','')::numeric, 0), 'pay_from', t->>'start_date', 'employed_from', t->>'start_date',
    'work_days', t->'work_days', 'leave_entitlement_days', (t->>'holiday_days')::numeric));
  update profiles set mobile = coalesce(nullif(a->>'mobile',''), mobile) where id = o.user_id;
  update wf_onboarding set status = 'complete', meta = meta || jsonb_build_object('approvedAt', now(), 'approvedBy', auth.uid()), updated_at = now() where id = o.id;
  insert into payroll_log (actor_id, about_id, what) values (auth.uid(), o.user_id, 'Approved the new starter form');
  insert into notifications (recipient_id, actor_id, type, title, body, entity_type) select o.user_id, auth.uid(), 'system', 'You are all set up', 'Your contract is under My pay.', 'my_pay' where o.user_id <> auth.uid();
end $$;

-- ── Who can call what ────────────────────────────────────────────────────────
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('wf_onboarding_bump','my_file_can_go','my_onboarding_save','my_onboarding_doc','my_onboarding_doc_remove','my_onboarding_accept','my_onboarding_submit','my_details_ask','onboarding_start','onboarding_rtw','onboarding_doc_add','onboarding_approve') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname <> 'wf_onboarding_bump' then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;

select 'Forms count their changes' as what, case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'wf_onboarding' and column_name = 'rev') then 'yes' else 'no' end as ready
union all select 'Approve reads the signed form', case when to_regprocedure('public.onboarding_approve(uuid,jsonb,integer)') is not null and to_regprocedure('public.onboarding_approve(uuid,jsonb)') is null then 'yes' else 'no' end
union all select 'Checked files are locked', case when exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'wf_documents_remove' and qual like '%my_file_can_go%') then 'yes' else 'no' end;
