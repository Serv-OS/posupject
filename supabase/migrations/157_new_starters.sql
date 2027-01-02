-- 157: New starters (Peter, 1 Jan 2027).
-- A new starter answers HMRC's starter questions, adds their ID and signs the
-- contract. People who run payroll check it and approve, and that fills in the
-- pay details. Table and step names follow ServOS Workforce (wf_onboarding,
-- wf_documents, wf_doc_templates), so the records can move there later.
--
-- Answers, ID and contracts can only be reached through the functions below:
-- your own, or everyone's for people who can see pay. Safe to run twice.

-- ── What payroll keeps about a person, on top of 155 ─────────────────────────
alter table public.payroll_people add column if not exists first_names text;            -- HMRC wants the names apart
alter table public.payroll_people add column if not exists last_name text;
alter table public.payroll_people add column if not exists job_title text;
alter table public.payroll_people add column if not exists bank_account_name text;
alter table public.payroll_people add column if not exists emergency_contact jsonb;     -- {name, phone, relationship}
alter table public.payroll_people add column if not exists right_to_work jsonb;         -- {status, method, checkedOn, checkedBy, expires}
alter table public.payroll_people add column if not exists starter_code text;           -- HMRC wants A, B or C even with a P45
do $$ begin
  alter table public.payroll_people add constraint payroll_people_starter_code check (starter_code in ('A','B','C'));
exception when duplicate_object then null; end $$;

create table if not exists public.wf_doc_templates (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('offer','contract')),
  name text not null, body text not null default '', active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

create table if not exists public.wf_onboarding (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  role_key text,                                    -- the job title
  steps jsonb not null default '[]'::jsonb,         -- [{key: offer|rtw|contract|bank, status, completedAt}]
  status text not null default 'inProgress' check (status in ('inProgress','submitted','complete')),
  first_shift_date date,
  meta jsonb not null default '{}'::jsonb,          -- terms, contract, signature, right to work check
  answers jsonb not null default '{}'::jsonb,       -- what they told us, kept as the starter checklist
  sent_at timestamptz,
  created_by uuid references public.profiles(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index if not exists wf_onboarding_one_open on public.wf_onboarding (user_id) where status <> 'complete';

create table if not exists public.wf_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  onboarding_id uuid references public.wf_onboarding(id) on delete cascade,
  type text not null check (type in ('RTW','shareCode','visaCheck','p45','other')),
  name text, file_url text not null,
  status text not null default 'pending' check (status in ('pending','approved')),
  expiry date, verified_by uuid references public.profiles(id), verified_at timestamptz, created_at timestamptz not null default now()
);
create index if not exists wf_documents_user on public.wf_documents (user_id);

-- A change someone asks for to their own details. Payroll says yes or no.
create table if not exists public.wf_detail_changes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete restrict,
  what jsonb not null, status text not null default 'waiting' check (status in ('waiting','done','refused')),
  created_at timestamptz not null default now(), decided_by uuid references public.profiles(id), decided_at timestamptz
);
create unique index if not exists wf_detail_changes_one on public.wf_detail_changes (user_id) where status = 'waiting';

do $$ declare t text; begin
  foreach t in array array['wf_doc_templates','wf_onboarding','wf_documents','wf_detail_changes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
-- Templates hold no personal details, so payroll people read and write them directly.
grant select, insert, update, delete on public.wf_doc_templates to authenticated;
drop policy if exists wf_doc_templates_all on public.wf_doc_templates;
create policy wf_doc_templates_all on public.wf_doc_templates for all to authenticated using (can_see_pay()) with check (can_see_pay());

-- ── Files: private, one folder a person ──────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wf-documents', 'wf-documents', false, 10485760, array['image/jpeg','image/png','application/pdf']) on conflict (id) do nothing;

create or replace function public.my_onboarding_is_open() returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from wf_onboarding where user_id = auth.uid() and status = 'inProgress') $$;

drop policy if exists wf_documents_add on storage.objects;
create policy wf_documents_add on storage.objects for insert to authenticated with check (bucket_id = 'wf-documents'
  and (can_see_pay() or (split_part(name, '/', 1) = auth.uid()::text and my_onboarding_is_open())));
drop policy if exists wf_documents_see on storage.objects;
create policy wf_documents_see on storage.objects for select to authenticated using (bucket_id = 'wf-documents'
  and (can_see_pay() or split_part(name, '/', 1) = auth.uid()::text));
drop policy if exists wf_documents_remove on storage.objects;
create policy wf_documents_remove on storage.objects for delete to authenticated using (bucket_id = 'wf-documents'
  and (can_see_pay() or (split_part(name, '/', 1) = auth.uid()::text and my_onboarding_is_open())));

-- ── Small helpers, not callable from outside ─────────────────────────────────
create or replace function public.onboarding_step(p_steps jsonb, p_key text, p_done boolean) returns jsonb language sql immutable as $$
  select coalesce((select jsonb_agg(x) from jsonb_array_elements(p_steps) x where x->>'key' <> p_key), '[]'::jsonb)
      || jsonb_build_object('key', p_key, 'status', case when p_done then 'complete' else 'pending' end, 'completedAt', case when p_done then to_jsonb(now()) else 'null'::jsonb end)
$$;
create or replace function public.onboarding_ip() returns text language plpgsql stable as $$
begin return nullif(trim(split_part(coalesce(nullif(current_setting('request.headers', true), '')::jsonb->>'x-forwarded-for', ''), ',', 1)), '');
exception when others then return null; end $$;
-- These are emailed from the shared support mailbox, so they never say who or what.
-- Where emailed_at is set here, the starter email goes instead and this is the bell only.
create or replace function public.tell_payroll(p_title text, p_body text) returns void language sql security definer set search_path = public as $$
  insert into notifications (recipient_id, actor_id, type, title, body, entity_type)
  select id, auth.uid(), 'system', p_title, p_body, 'payroll' from profiles where (role = 'owner' or (role = 'editor' and pay_access)) and id is distinct from auth.uid()
$$;
create or replace function public.onboarding_docs(p_id uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'type', type, 'name', name, 'file_url', file_url, 'status', status) order by created_at), '[]'::jsonb) from wf_documents where onboarding_id = p_id
$$;

-- ── The new starter's side: only ever their own ──────────────────────────────
create or replace function public.my_onboarding() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', o.id, 'status', o.status, 'answers', o.answers, 'terms', o.meta->'terms', 'offerText', o.meta->'offerText', 'offerAccepted', o.meta->'offerAccepted',
    'contractText', o.meta->'contractText', 'signature', o.meta->'signature', 'note', o.meta->'note', 'docs', onboarding_docs(o.id))
    from wf_onboarding o where o.user_id = auth.uid() order by o.created_at desc limit 1
$$;

create or replace function public.my_open_case() returns wf_onboarding language plpgsql security definer set search_path = public as $$
declare o wf_onboarding;
begin
  select * into o from wf_onboarding where user_id = auth.uid() and status = 'inProgress' for update;
  if o.id is null then raise exception 'This form is not open. Ask whoever runs payroll if something needs changing.'; end if;
  return o;
end $$;

create or replace function public.my_onboarding_save(p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case(); ok jsonb;
begin
  if length(p::text) > 20000 then raise exception 'That is too much text.'; end if;
  select coalesce(jsonb_object_agg(key, value), '{}') into ok from jsonb_each(p) where key = any (array['terms_ok','terms_note','first_names','last_name','dob','gender','address','postcode',
    'mobile','ni_number','no_ni','ec_name','ec_phone','ec_relationship','has_p45','p45_left','p45_code','p45_month1','p45_pay','p45_tax','other_job','has_pension','since_april',
    'has_loan','loan_stop','loans','bank_account_name','sort_code','account_number','british','id_kind','share_code','declared']);
  if ok ? 'share_code' and ok->>'share_code' is distinct from o.answers->>'share_code' then update wf_onboarding set meta = meta - 'rtw', steps = onboarding_step(steps, 'rtw', false) where id = o.id; end if;
  update wf_onboarding set answers = o.answers || ok, updated_at = now(),
    steps = onboarding_step(steps, 'bank', coalesce((o.answers || ok)->>'sort_code','') <> '' and coalesce((o.answers || ok)->>'account_number','') <> '') where id = o.id;
end $$;

create or replace function public.my_onboarding_doc(p_type text, p_path text, p_name text) returns uuid language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case(); r uuid;
begin
  if p_path not like auth.uid()::text || '/%' or p_path like '%..%' or not exists (select 1 from storage.objects where bucket_id = 'wf-documents' and name = p_path) then
    raise exception 'That file did not arrive. Add it again.'; end if;
  if (select count(*) from wf_documents where onboarding_id = o.id) >= 12 then raise exception 'That is the most files you can add. Remove one first.'; end if;
  insert into wf_documents (user_id, onboarding_id, type, name, file_url) values (auth.uid(), o.id, p_type, left(p_name, 120), p_path) returning id into r;
  -- New ID has to be checked again.
  if p_type = 'RTW' then update wf_onboarding set meta = meta - 'rtw', steps = onboarding_step(steps, 'rtw', false) where id = o.id; end if;
  return r;
end $$;
create or replace function public.my_onboarding_doc_remove(p_doc uuid) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case();
begin delete from wf_documents where id = p_doc and onboarding_id = o.id and status = 'pending'; end $$;

create or replace function public.my_onboarding_accept() returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case();
begin
  if coalesce(o.meta->>'offerText','') = '' or o.meta ? 'offerAccepted' then return; end if;
  update wf_onboarding set meta = meta || jsonb_build_object('offerAccepted', jsonb_build_object('acceptedAt', now(), 'ip', onboarding_ip(), 'via', 'login')), steps = onboarding_step(steps, 'offer', true), updated_at = now() where id = o.id;
end $$;

-- p_seen is the contract they had on screen, so nobody signs words they did not see.
create or replace function public.my_onboarding_sign(p_name text, p_seen text) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case();
begin
  if length(trim(coalesce(p_name,''))) < 3 then raise exception 'Type your full name to sign.'; end if;
  if coalesce(o.meta->>'contractText','') = '' then raise exception 'There is no contract to sign yet.'; end if;
  if o.meta->>'contractText' is distinct from p_seen then raise exception 'The contract has changed since you opened it. Read it again, then sign.'; end if;
  if o.meta ? 'signature' then return; end if;
  update wf_onboarding set meta = meta || jsonb_build_object('signature', jsonb_build_object('name', left(trim(p_name),120), 'signedAt', now(), 'ip', onboarding_ip())),
    steps = onboarding_step(steps, 'contract', true), updated_at = now() where id = o.id;
end $$;

create or replace function public.my_onboarding_submit() returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := my_open_case(); k text;
begin
  foreach k in array array['first_names','last_name','dob','gender','address','postcode','ec_name','ec_phone','bank_account_name','sort_code','account_number'] loop
    if trim(coalesce(o.answers->>k,'')) = '' then raise exception 'Something is missing. Go back and check your answers.'; end if;
  end loop;
  if coalesce(o.answers->>'declared','') <> 'true' then raise exception 'Confirm your answers are right first.'; end if;
  if coalesce(o.answers->>'share_code','') = '' and not exists (select 1 from wf_documents where onboarding_id = o.id and type = 'RTW') then raise exception 'Add your ID or your share code first.'; end if;
  if coalesce(o.meta->>'offerText','') <> '' and not o.meta ? 'offerAccepted' then raise exception 'Accept the offer first.'; end if;
  if not o.meta ? 'signature' then raise exception 'Sign the contract first.'; end if;
  update wf_onboarding set status = 'submitted', meta = (meta - 'note') || jsonb_build_object('submittedAt', now()), updated_at = now() where id = o.id;
  perform tell_payroll('New starter form finished', 'Check it in Payroll, People.');
end $$;

-- Your own details, with the numbers mostly hidden.
create or replace function public.my_details() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('address', p.address, 'postcode', p.postcode, 'mobile', f.mobile, 'emergency_contact', p.emergency_contact, 'bank_account_name', p.bank_account_name,
    'sort_end', right(p.sort_code, 2), 'account_end', right(p.account_number, 4), 'waiting', (select to_jsonb(c.created_at) from wf_detail_changes c where c.user_id = p.user_id and c.status = 'waiting'))
    from payroll_people p join profiles f on f.id = p.user_id where p.user_id = auth.uid()
$$;
create or replace function public.my_details_ask(p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare ok jsonb;
begin
  if not exists (select 1 from payroll_people where user_id = auth.uid()) then raise exception 'You are not on the payroll yet.'; end if;
  select jsonb_object_agg(key, value) into ok from jsonb_each(p) where key = any (array['address','postcode','mobile','emergency_contact','bank_account_name','sort_code','account_number']);
  if ok is null or length(ok::text) > 4000 then raise exception 'There is nothing to change.'; end if;
  if (ok ? 'sort_code' or ok ? 'account_number') and not (coalesce(ok->>'sort_code','') ~ '^\d{6}$' and coalesce(ok->>'account_number','') ~ '^\d{8}$') then raise exception 'Check the sort code and account number.'; end if;
  delete from wf_detail_changes where user_id = auth.uid() and status = 'waiting';
  insert into wf_detail_changes (user_id, what) values (auth.uid(), ok);
  perform tell_payroll('A change to check', 'Say yes or no in Payroll, People.');
end $$;

-- ── The payroll side ─────────────────────────────────────────────────────────
create or replace function public.onboarding_list(p_why text) returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform payroll_check();
  if exists (select 1 from wf_onboarding) then insert into payroll_log (actor_id, what) values (auth.uid(), 'Opened the new starters: ' || left(coalesce(nullif(p_why,''),'not said'), 60)); end if;
  return jsonb_build_object(
    'cases', (select coalesce(jsonb_agg(to_jsonb(o) || jsonb_build_object('docs', onboarding_docs(o.id)) order by o.created_at desc), '[]') from wf_onboarding o),
    'changes', (select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at), '[]') from wf_detail_changes c where c.status = 'waiting'));
end $$;

-- p: {user_id, terms, contractName, contractBody, contractText, offerText}
create or replace function public.onboarding_start(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare o wf_onboarding; u uuid := (p->>'user_id')::uuid; m jsonb := jsonb_build_object('terms', p->'terms', 'contractName', p->'contractName', 'contractBody', p->'contractBody', 'contractText', p->'contractText', 'offerText', p->'offerText'); r uuid;
begin
  perform payroll_check();
  if coalesce(p->>'contractText','') = '' then raise exception 'Pick a contract first.'; end if;
  if coalesce(p->'terms'->>'start_date','') = '' then raise exception 'Add the start date first.'; end if;
  select * into o from wf_onboarding where user_id = u and status <> 'complete' for update;
  if o.id is null then
    insert into wf_onboarding (user_id, role_key, first_shift_date, meta, steps, created_by) values (u, p->'terms'->>'job_title', (p->'terms'->>'start_date')::date, m,
      case when coalesce(p->>'offerText','') = '' then '[]'::jsonb else onboarding_step('[]', 'offer', false) end || onboarding_step('[]', 'rtw', false) || onboarding_step('[]', 'contract', false) || onboarding_step('[]', 'bank', false), auth.uid()) returning id into r;
    insert into notifications (recipient_id, actor_id, type, title, body, entity_type, emailed_at) select u, auth.uid(), 'system', 'Your new starter form', 'Fill it in under My pay. It takes a few minutes.', 'my_pay', now() where u <> auth.uid();
    insert into payroll_log (actor_id, about_id, what) values (auth.uid(), u, 'Started a new starter form');
    return r;
  end if;
  -- New words in the contract need a new signature, and a new offer a new yes.
  update wf_onboarding set role_key = p->'terms'->>'job_title', first_shift_date = (p->'terms'->>'start_date')::date, updated_at = now(),
    meta = (case when o.meta->>'contractText' is distinct from p->>'contractText' then meta - 'signature' else meta end - case when o.meta->>'offerText' is distinct from p->>'offerText' then 'offerAccepted' else '' end) || m,
    steps = case when o.meta->>'contractText' is distinct from p->>'contractText' then onboarding_step(steps, 'contract', false) else steps end,
    status = case when o.meta->>'contractText' is distinct from p->>'contractText' or o.meta->>'offerText' is distinct from p->>'offerText' then 'inProgress' else status end where id = o.id;
  insert into payroll_log (actor_id, about_id, what) values (auth.uid(), u, 'Changed the terms on a new starter form');
  return o.id;
end $$;

create or replace function public.onboarding_case(p_id uuid) returns wf_onboarding language plpgsql security definer set search_path = public as $$
declare o wf_onboarding;
begin
  perform payroll_check();
  select * into o from wf_onboarding where id = p_id for update;
  if o.id is null then raise exception 'That new starter form is gone. Load the page again.'; end if;
  if o.status = 'complete' then raise exception 'This one is already approved.'; end if;
  return o;
end $$;

create or replace function public.onboarding_back(p_id uuid, p_note text) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := onboarding_case(p_id);
begin
  if trim(coalesce(p_note,'')) = '' then raise exception 'Say what needs changing.'; end if;
  update wf_onboarding set status = 'inProgress', meta = meta || jsonb_build_object('note', left(p_note, 500)), answers = answers - 'declared', updated_at = now() where id = o.id;
  insert into notifications (recipient_id, actor_id, type, title, body, entity_type, emailed_at) values (o.user_id, auth.uid(), 'system', 'Your new starter form needs a change', 'Open My pay to see what.', 'my_pay', now());
end $$;

-- p: {method: photo|original|share_code|service, checkedOn, expires}. A photo alone is
-- allowed (Peter, 1 Jan 2027) and is recorded as just that, never as the original.
create or replace function public.onboarding_rtw(p_id uuid, p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := onboarding_case(p_id);
begin
  if coalesce(p->>'method','') not in ('photo','original','share_code','service') then raise exception 'Say how you checked it.'; end if;
  if coalesce(p->>'checkedOn','') = '' or (p->>'checkedOn')::date > current_date then raise exception 'Add the day you checked it. It cannot be in the future.'; end if;
  if p->>'method' = 'share_code' and not exists (select 1 from wf_documents where onboarding_id = o.id and type = 'visaCheck') then raise exception 'Add the page GOV.UK gave you first. You have to keep a copy.'; end if;
  if p->>'method' <> 'share_code' and not exists (select 1 from wf_documents where onboarding_id = o.id and type in ('RTW','visaCheck')) then raise exception 'There is no copy of the ID. You have to keep one.'; end if;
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
end $$;

create or replace function public.onboarding_approve(p_id uuid, p_person jsonb) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := onboarding_case(p_id);
begin
  if o.status <> 'submitted' then raise exception 'They have not finished the form yet.'; end if;
  if not o.meta ? 'signature' then raise exception 'The contract is not signed yet.'; end if;
  if not o.meta ? 'rtw' then raise exception 'Record the right to work check first.'; end if;
  perform payroll_person_save(p_person || jsonb_build_object('user_id', o.user_id, 'right_to_work', o.meta->'rtw'));
  update profiles set mobile = coalesce(nullif(o.answers->>'mobile',''), mobile) where id = o.user_id;
  update wf_onboarding set status = 'complete', meta = meta || jsonb_build_object('approvedAt', now(), 'approvedBy', auth.uid()), updated_at = now() where id = o.id;
  insert into payroll_log (actor_id, about_id, what) values (auth.uid(), o.user_id, 'Approved the new starter form');
  insert into notifications (recipient_id, actor_id, type, title, body, entity_type) select o.user_id, auth.uid(), 'system', 'You are all set up', 'Your contract is under My pay.', 'my_pay' where o.user_id <> auth.uid();
end $$;

-- The page deletes the files first. This refuses while any are left.
create or replace function public.onboarding_cancel(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare o wf_onboarding := onboarding_case(p_id);
begin
  if exists (select 1 from wf_documents d join storage.objects s on s.bucket_id = 'wf-documents' and s.name = d.file_url where d.onboarding_id = o.id) then raise exception 'Their ID could not be deleted, so nothing was removed. Try again.'; end if;
  delete from wf_onboarding where id = o.id;
  insert into payroll_log (actor_id, about_id, what) values (auth.uid(), o.user_id, 'Removed a new starter form');
end $$;

create or replace function public.detail_change_decide(p_id uuid, p_yes boolean) returns void language plpgsql security definer set search_path = public as $$
declare c wf_detail_changes;
begin
  perform payroll_check();
  select * into c from wf_detail_changes where id = p_id and status = 'waiting' for update;
  if c.id is null then raise exception 'That change has already been dealt with.'; end if;
  if p_yes and c.user_id = auth.uid() and coalesce((select role from profiles where id = auth.uid()),'') <> 'owner' then raise exception 'Someone else has to say yes to your own change.'; end if;
  if p_yes then
    perform payroll_person_save((c.what - 'mobile') || jsonb_build_object('user_id', c.user_id));
    if coalesce(c.what->>'mobile','') <> '' then update profiles set mobile = c.what->>'mobile' where id = c.user_id; end if;
  end if;
  update wf_detail_changes set status = case when p_yes then 'done' else 'refused' end, decided_by = auth.uid(), decided_at = now() where id = c.id;
  insert into notifications (recipient_id, actor_id, type, title, body, entity_type) select c.user_id, auth.uid(), 'system', case when p_yes then 'Your details are changed' else 'Your details were not changed' end,
    case when p_yes then 'If you did not ask for this, tell whoever runs payroll now.' else 'Ask whoever runs payroll if you are not sure why.' end, 'my_pay' where c.user_id <> auth.uid();
end $$;

-- ── Who can call what ────────────────────────────────────────────────────────
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('onboarding_step','onboarding_ip','tell_payroll','onboarding_docs','my_open_case','onboarding_case','my_onboarding_is_open','my_onboarding','my_onboarding_save','my_onboarding_doc','my_onboarding_doc_remove','my_onboarding_accept',
     'my_onboarding_sign','my_onboarding_submit','my_details','my_details_ask','onboarding_list','onboarding_start','onboarding_back','onboarding_rtw','onboarding_doc_add','onboarding_approve','onboarding_cancel','detail_change_decide') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not in ('onboarding_step','onboarding_ip','tell_payroll','onboarding_docs','my_open_case','onboarding_case') then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;

select 'New starter tables' as what, count(*)::text as ready from information_schema.tables where table_schema = 'public' and table_name in ('wf_doc_templates','wf_onboarding','wf_documents','wf_detail_changes')
union all select 'Private file store', case when exists (select 1 from storage.buckets where id = 'wf-documents' and not public) then 'yes' else 'no' end
union all select 'File rules', count(*)::text from pg_policies where schemaname = 'storage' and policyname like 'wf_documents_%';
