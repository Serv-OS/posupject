-- 150_food_hall_groups.sql (safe to run twice)
--
-- Food hall groups (Peter, 31 Dec 2026, spec doc 24 Dec): a food hall signs
-- ONE quote for several units. Each unit is its own company (Part of the
-- hall) with its own site. The hall pays ONE bill. Each unit still sees its
-- own part of the bill on its Back Office Billing page, marked Paid by the
-- hall, and every unit is warned when the hall's bill is overdue.
--
--   companies.parent_company_id     (already there) = Part of
--   quote_line_items.unit_location_id  which unit a line is for; null = All units
--   quotes.bill_to_company_id       who pays: null = the quote's company
--   invoice_line_items.unit_location_id  copied from the quote or the schedule
--   invoices.unit_location_ids / unit_amounts  kept by a trigger from the lines,
--                                   so the unit pages never add up lines
--   recurring_invoices.is_group     the hall's one schedule: each line carries
--                                   its unit and the day it starts (go live)
--
-- execute_quote makes one onboarding per unit. The go live trigger starts
-- each unit's lines on the hall's schedule on that unit's own go live day.
-- Quotes with no units work exactly as before.

alter table public.quote_line_items
  add column if not exists unit_location_id uuid references public.locations(id) on delete set null;
comment on column public.quote_line_items.unit_location_id is 'Food hall quote: the unit (its site) this line is for. Null = the whole quote (All units, or an ordinary quote).';

alter table public.quotes
  add column if not exists bill_to_company_id uuid references public.companies(id) on delete set null;
comment on column public.quotes.bill_to_company_id is 'Who is billed when it is not the quote''s own company: a unit''s quote billed to its food hall. Null = the quote''s company.';

alter table public.invoice_line_items
  add column if not exists unit_location_id uuid references public.locations(id) on delete set null;

alter table public.invoices
  add column if not exists unit_location_ids uuid[],
  add column if not exists unit_amounts jsonb;
comment on column public.invoices.unit_location_ids is 'Food hall bill: the units (sites) whose lines are on it. Kept from the lines by trg_invoice_units.';
comment on column public.invoices.unit_amounts is 'Food hall bill: each unit''s own amount including tax, {location_id: amount}. Kept from the lines by trg_invoice_units.';
create index if not exists invoices_unit_location_ids on public.invoices using gin (unit_location_ids);

alter table public.recurring_invoices
  add column if not exists is_group boolean not null default false;
comment on column public.recurring_invoices.is_group is 'A food hall''s one schedule. Each line names its unit (unit_location_id, unit_name) and starts on starts_on, that unit''s go live; a line with no starts_on is not billed yet. invoice-recurring charges the part month.';

-- ── An invoice's units, from its lines ────────────────────────────────────
create or replace function public.refresh_invoice_units(p_invoice uuid)
 returns void
 language sql
 security definer
 set search_path = public
as $$
  update public.invoices i set
    unit_location_ids = s.ids,
    unit_amounts = s.amounts
  from (
    select array_agg(u.unit_location_id order by u.unit_location_id) as ids,
           jsonb_object_agg(u.unit_location_id::text, u.amount) as amounts
      from (
        select li.unit_location_id,
               round(sum(coalesce(li.qty,1) * coalesce(li.unit_price,0) * (1 + coalesce(li.tax_rate,0)/100.0)), 2) as amount
          from public.invoice_line_items li
         where li.invoice_id = p_invoice and li.unit_location_id is not null
         group by li.unit_location_id
      ) u
  ) s
  where i.id = p_invoice
    and (i.unit_location_ids is distinct from s.ids or i.unit_amounts is distinct from s.amounts);
$$;

create or replace function public.trg_invoice_units()
 returns trigger
 language plpgsql
 security definer
 set search_path = public
as $$
begin
  if tg_op in ('UPDATE','DELETE') then perform public.refresh_invoice_units(old.invoice_id); end if;
  if tg_op in ('INSERT','UPDATE') and (tg_op = 'INSERT' or new.invoice_id is distinct from old.invoice_id) then
    perform public.refresh_invoice_units(new.invoice_id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_invoice_units on public.invoice_line_items;
create trigger trg_invoice_units
  after insert or update or delete on public.invoice_line_items
  for each row execute function public.trg_invoice_units();

-- ── Signing: one onboarding per unit ──────────────────────────────────────
create or replace function public.execute_quote(p_quote_id uuid)
 returns void
 language plpgsql
 security definer
 set search_path = public
as $function$
declare
  q public.quotes%rowtype;
  d public.deals%rowtype;
  ob_id uuid;
  site uuid;
  u record;
begin
  select * into q from public.quotes where id = p_quote_id;
  if q.id is null then return; end if;

  update public.quotes set status = 'won' where id = p_quote_id and status <> 'won';

  if q.deal_id is not null then
    select * into d from public.deals where id = q.deal_id;
  end if;

  if d.id is not null and d.stage <> 'closed_won' then
    update public.deals set stage = 'closed_won', closed_at = now() where id = d.id;
    insert into public.stage_history (object_type, object_id, from_stage, to_stage, changed_by)
      values ('deal', d.id, d.stage, 'closed_won', d.owner_id);
  end if;

  -- Food hall quote: one onboarding for each unit on it, on that unit's own
  -- company and site, grouped by the hall (the units' Part of).
  if exists (select 1 from public.quote_line_items where quote_id = q.id and unit_location_id is not null) then
    for u in
      select distinct li.unit_location_id as loc, l.company_id
        from public.quote_line_items li
        join public.locations l on l.id = li.unit_location_id
       where li.quote_id = q.id and li.unit_location_id is not null
    loop
      if exists (select 1 from public.onboardings o
                  where o.location_id = u.loc
                    and (o.deal_id is not distinct from q.deal_id)
                    and o.stage not in ('live','handover_to_support')) then
        continue;
      end if;
      if exists (select 1 from public.onboardings o where o.location_id = u.loc and o.notes like '%quote #' || q.quote_number) then
        continue;
      end if;
      insert into public.onboardings (company_id, deal_id, owner_id, location_id, target_go_live, notes)
        values (coalesce(u.company_id, q.company_id), q.deal_id, coalesce(d.owner_id, q.created_by), u.loc, q.go_live_date,
                'Auto-created from accepted food hall quote #' || q.quote_number)
        returning id into ob_id;
      insert into public.stage_history (object_type, object_id, from_stage, to_stage, changed_by)
        values ('onboarding', ob_id, null, 'kickoff', coalesce(d.owner_id, q.created_by));
      if d.id is not null then
        insert into public.associations (from_type, from_id, to_type, to_id, label)
          select 'onboarding', ob_id, 'contact', a.to_id, a.label
          from public.associations a where a.from_type = 'deal' and a.from_id = d.id and a.to_type = 'contact';
      end if;
    end loop;
    return;
  end if;

  if d.id is null then return; end if;

  -- The site being installed: the quote's, else one linked to the deal,
  -- else the company's only site.
  site := q.location_id;
  if site is null then
    select a.to_id into site from public.associations a
     where a.from_type = 'deal' and a.from_id = d.id and a.to_type = 'location'
     order by a.created_at limit 1;
  end if;
  if site is null and d.company_id is not null then
    select min(l.id::text)::uuid into site from public.locations l
     where l.company_id = d.company_id
    having count(*) = 1;
  end if;

  -- Onboarding (one per deal)
  select id into ob_id from public.onboardings where deal_id = d.id limit 1;
  if ob_id is null then
    insert into public.onboardings (company_id, deal_id, owner_id, location_id, target_go_live, notes)
      values (d.company_id, d.id, d.owner_id, site, q.go_live_date, 'Auto-created from accepted quote #' || q.quote_number)
      returning id into ob_id;
    insert into public.stage_history (object_type, object_id, from_stage, to_stage, changed_by)
      values ('onboarding', ob_id, null, 'kickoff', d.owner_id);
    -- copy location + contact associations from the deal
    insert into public.associations (from_type, from_id, to_type, to_id, label)
      select 'onboarding', ob_id, 'location', a.to_id, coalesce(a.label, 'affected_location')
      from public.associations a where a.from_type = 'deal' and a.from_id = d.id and a.to_type = 'location';
    insert into public.associations (from_type, from_id, to_type, to_id, label)
      select 'onboarding', ob_id, 'contact', a.to_id, a.label
      from public.associations a where a.from_type = 'deal' and a.from_id = d.id and a.to_type = 'contact';
  elsif site is not null then
    update public.onboardings set location_id = site where id = ob_id and location_id is null;
  end if;
end;
$function$;

-- ── Go live: start this unit's lines on the hall's one schedule ───────────
-- Returns true when the onboarding's site is billed through a food hall (so
-- the ordinary one-schedule-per-quote path is skipped).
create or replace function public.start_hall_billing(p_location uuid, p_live_day date)
 returns boolean
 language plpgsql
 security definer
 set search_path = public
as $$
declare
  q record;
  payer uuid;
  freq text;
  bt text;
  starts date;
  sched public.recurring_invoices%rowtype;
  new_lines jsonb;
  n_lines int;
  contact_email text;
  payer_name text;
  found_any boolean := false;
begin
  if p_location is null then return false; end if;

  -- Every won quote with lines for this unit: a food hall quote, or the
  -- unit's own quote billed to its hall.
  for q in
    select qt.* from public.quotes qt
     where qt.status in ('won','paid','signed')
       and (exists (select 1 from public.quote_line_items li where li.quote_id = qt.id and li.unit_location_id = p_location)
            or (qt.bill_to_company_id is not null and qt.location_id = p_location))
     order by qt.signed_at nulls last, qt.created_at
  loop
    found_any := true;
    payer := coalesce(q.bill_to_company_id, q.company_id);
    starts := p_live_day + coalesce(q.saas_start_days, 0);
    select co.name into payer_name from public.companies co where co.id = payer;
    select c.email into contact_email from public.contacts c where c.id = q.contact_id;

    for freq, bt in values ('monthly','monthly'), ('annual','annual') loop
      -- This quote's lines for this unit, plus (on a hall quote) the All
      -- units lines, which start with the first unit to go live.
      select jsonb_agg(jsonb_build_object(
               'name', li.name,
               'description', li.description,
               'qty', coalesce(li.qty, 1),
               'unit_price', round(coalesce(li.unit_price,0) * (1 - coalesce(li.discount,0)/100.0), 2),
               'tax_rate', li.tax_rate,
               'product_id', li.product_id,
               'unit_location_id', coalesce(li.unit_location_id, case when q.bill_to_company_id is not null then p_location end),
               'unit_name', (select coalesce(c2.name, l2.name) from public.locations l2 left join public.companies c2 on c2.id = l2.company_id
                              where l2.id = coalesce(li.unit_location_id, case when q.bill_to_company_id is not null then p_location end)),
               'quote_id', q.id,
               'starts_on', starts
             ) order by li.sort), count(*)
        into new_lines, n_lines
        from public.quote_line_items li
       where li.quote_id = q.id
         and li.billing_type = bt
         and coalesce(li.category,'saas') <> 'payments'
         -- this unit's lines, and the lines for the whole quote (All units on a
         -- hall quote; every line on a unit's own quote billed to its hall)
         and (li.unit_location_id = p_location or li.unit_location_id is null);
      if coalesce(n_lines,0) = 0 then continue; end if;

      select * into sched from public.recurring_invoices r
       where r.company_id = payer and r.is_group and r.active and r.frequency = freq and r.currency = coalesce(q.currency,'GBP')
       order by r.created_at limit 1;

      if sched.id is null then
        insert into public.recurring_invoices
          (label, company_id, location_id, contact_id, email_to, frequency, day_of_month, next_run, due_days,
           tax_rate, lines, terms, notes, auto_send, active, created_by, currency, quote_id, source, is_group)
        values
          ('Software · ' || coalesce(payer_name, 'food hall') || ' (all units)' || case when freq = 'annual' then ' (annual)' else '' end,
           payer, null, q.contact_id, contact_email, freq,
           1,                      -- one bill on the 1st; a unit's first bill charges its part month
           starts, 14,
           coalesce(q.tax_rate, case when q.currency = 'USD' then 0 else 20 end),
           new_lines, q.terms,
           'Food hall bill: one invoice for every unit, each unit''s lines from its own go live. From quote #' || q.quote_number || '.',
           contact_email is not null, true, q.created_by, coalesce(q.currency,'GBP'), q.id, 'go_live', true);
        continue;
      end if;

      -- The schedule exists: start this unit's lines (and any All units lines
      -- still waiting), and add lines from this quote it does not have yet.
      update public.recurring_invoices r set lines = (
        select coalesce(jsonb_agg(
                 case when (x->>'starts_on') is null
                           and (x->>'unit_location_id' = p_location::text or x->>'unit_location_id' is null)
                      then x || jsonb_build_object('starts_on', starts) else x end), '[]'::jsonb)
          from jsonb_array_elements(r.lines) x)
       where r.id = sched.id;

      if not exists (
        select 1 from public.recurring_invoices r, jsonb_array_elements(r.lines) x
         where r.id = sched.id and x->>'quote_id' = q.id::text
           and coalesce(x->>'unit_location_id','') = coalesce(p_location::text,'')
      ) then
        update public.recurring_invoices r set lines = r.lines || (
          select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(new_lines) x
           where x->>'unit_location_id' = p_location::text
              or (x->>'unit_location_id' is null and not exists (
                    select 1 from jsonb_array_elements(r.lines) y
                     where y->>'quote_id' = q.id::text and y->>'unit_location_id' is null)))
         where r.id = sched.id;
      end if;
      -- A schedule whose next bill is after this unit starts still charges
      -- the unit from its start (invoice-recurring catches up the part month).
    end loop;
  end loop;
  return found_any;
end;
$$;

create or replace function public.start_saas_billing_on_live()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  q record;
  freq text;
  bt text;
  region_tz text;
  live_day date;
  first_bill date;
  line_rows jsonb;
  n_lines int;
  contact_email text;
  company_name text;
begin
  -- Only on the way IN to live/handover, and only once.
  if new.stage is not distinct from old.stage then return new; end if;
  if new.stage not in ('live','handover_to_support') then return new; end if;
  if old.stage in ('live','handover_to_support') then return new; end if;
  if new.went_live_at is null then
    update public.onboardings set went_live_at = now() where id = new.id;
  end if;

  -- A food hall unit: its lines join the hall's one schedule from today.
  if new.location_id is not null then
    region_tz := case when exists (select 1 from public.quote_line_items li join public.quotes qq on qq.id = li.quote_id
                                     where li.unit_location_id = new.location_id and qq.currency = 'USD')
                      then 'America/Los_Angeles' else 'Europe/London' end;
    if public.start_hall_billing(new.location_id, (now() at time zone region_tz)::date) then
      return new;
    end if;
  end if;

  if new.deal_id is null then return new; end if;

  -- The quote the customer signed: the most recently signed won quote on this deal.
  select qt.* into q
    from public.quotes qt
   where qt.deal_id = new.deal_id
     and qt.status in ('won','paid','signed')
   order by qt.signed_at desc nulls last, qt.accepted_at desc nulls last, qt.created_at desc
   limit 1;
  if not found then return new; end if;

  -- The customer's day, the same way invoice-recurring decides "today" for a schedule.
  region_tz := case when q.currency = 'USD' then 'America/Los_Angeles' else 'Europe/London' end;
  live_day  := (now() at time zone region_tz)::date;
  first_bill := live_day + coalesce(q.saas_start_days, 0);

  select c.email into contact_email from public.contacts c where c.id = q.contact_id;
  select co.name into company_name from public.companies co where co.id = q.company_id;

  -- One schedule per billing frequency. Only software: card-processing
  -- 'payments' lines are margin, not a subscription, and 'usage' has no
  -- fixed amount to schedule.
  for freq, bt in values ('monthly','monthly'), ('annual','annual') loop
    select jsonb_agg(jsonb_build_object(
             'name', li.name,
             'description', li.description,
             'qty', coalesce(li.qty, 1),
             -- the price the customer agreed, discount applied, per period
             'unit_price', round(coalesce(li.unit_price,0) * (1 - coalesce(li.discount,0)/100.0), 2),
             'tax_rate', li.tax_rate
           ) order by li.sort), count(*)
      into line_rows, n_lines
      from public.quote_line_items li
     where li.quote_id = q.id
       and li.billing_type = bt
       and coalesce(li.category,'saas') <> 'payments';
    if coalesce(n_lines,0) = 0 then continue; end if;
    if exists (select 1 from public.recurring_invoices r where r.quote_id = q.id and r.frequency = freq and r.active) then continue; end if;

    insert into public.recurring_invoices
      (label, company_id, location_id, contact_id, email_to, frequency, day_of_month, next_run, due_days,
       tax_rate, lines, terms, notes, auto_send, active, created_by, currency, quote_id, source)
    values
      ('Software · ' || coalesce(company_name, 'customer') || case when freq = 'annual' then ' (annual)' else '' end,
       q.company_id,
       coalesce(q.location_id, new.location_id),
       q.contact_id,
       contact_email,
       freq,
       least(extract(day from first_bill)::int, 28),
       first_bill,
       14,
       coalesce(q.tax_rate, case when q.currency = 'USD' then 0 else 20 end),
       line_rows,
       q.terms,
       'Started automatically when the account went live on ' || to_char(live_day, 'DD Mon YYYY')
         || case when coalesce(q.saas_start_days,0) > 0 then ', with ' || q.saas_start_days || ' days before the first bill' else '' end
         || '. From quote #' || q.quote_number || '.',
       -- with nobody to send to, an auto-sent invoice would sit as a draft and clog the daily send window
       contact_email is not null,
       true,
       q.created_by,
       coalesce(q.currency, 'GBP'),
       q.id,
       'go_live');
  end loop;
  return new;
end;
$$;

-- Check: every new column is there (expect 7) and the invoice trigger (expect 1).
select
  (select count(*) from information_schema.columns where table_schema = 'public' and (
     (table_name = 'quote_line_items' and column_name = 'unit_location_id') or
     (table_name = 'quotes' and column_name = 'bill_to_company_id') or
     (table_name = 'invoice_line_items' and column_name = 'unit_location_id') or
     (table_name = 'invoices' and column_name in ('unit_location_ids','unit_amounts')) or
     (table_name = 'recurring_invoices' and column_name = 'is_group') or
     (table_name = 'companies' and column_name = 'parent_company_id'))) as columns_7,
  (select count(*) from pg_trigger where tgname = 'trg_invoice_units') as invoice_trigger_1;
