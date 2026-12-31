-- 151_food_hall_units_are_sites.sql (safe to run twice)
--
-- Peter, 31 Dec 2026: a food hall is ONE company and its units are its own
-- sites (locations). Each unit line on the hall's monthly bill is now named
-- by its site (for example "CW - Dodo Chicken") when the site is the hall's
-- own, and by its company only when the unit is a separate company.
-- Only start_hall_billing changes; nothing else.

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
               'unit_name', (select case when l2.company_id = payer then l2.name else coalesce(c2.name, l2.name) end from public.locations l2 left join public.companies c2 on c2.id = l2.company_id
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

-- Check: expect 1
select count(*) as fn_1 from pg_proc where proname = 'start_hall_billing'
  and prosrc like '%when l2.company_id = payer then l2.name%';
