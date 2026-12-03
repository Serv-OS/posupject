-- 139_us_tax_table.sql (ADDITIVE, safe to run twice; never overwrites edits)
--
-- The US sales tax table, state by state (Peter, 2 to 3 Dec 2026: no paid tax
-- software, "this must be public information"; "edit this and see it in the
-- software"). Seen and edited on CRM Settings > US sales tax.
--
--  us_tax_states: one row per state: registered with us or not, and the sales
--                 level at which a state says we must register (nexus).
--  us_tax_rules:  dated rules per state: what is taxed from a date. The rule in
--                 force on a quote or invoice's date is the one used.
--
-- Tax is only ever charged where registered = true (California today).
-- CRM only. The POS does not read these tables.

create table if not exists public.us_tax_states (
  state               text primary key check (state ~ '^[A-Z]{2}$'),
  name                text not null,
  has_sales_tax       boolean not null default true,
  registered          boolean not null default false,
  registered_from     date,
  nexus_sales_usd     numeric,
  nexus_transactions  integer,
  nexus_note          text,
  note                text,
  updated_at          timestamptz not null default now(),
  updated_by          uuid
);

create table if not exists public.us_tax_rules (
  id             uuid primary key default gen_random_uuid(),
  state          text not null references public.us_tax_states(state) on delete cascade,
  from_date      date not null default '1900-01-01',
  hardware       boolean not null default true,
  saas           boolean not null default false,
  services       boolean not null default false,
  payments       boolean not null default false,
  saas_share     numeric check (saas_share is null or (saas_share > 0 and saas_share <= 1)),
  saas_rate_pct  numeric check (saas_rate_pct is null or (saas_rate_pct >= 0 and saas_rate_pct < 20)),
  source         text,
  note           text,
  checked_on     date,
  updated_at     timestamptz not null default now(),
  updated_by     uuid,
  unique (state, from_date)
);

alter table public.us_tax_states enable row level security;
alter table public.us_tax_rules  enable row level security;

drop policy if exists us_tax_states_read  on public.us_tax_states;
drop policy if exists us_tax_states_write on public.us_tax_states;
drop policy if exists us_tax_rules_read   on public.us_tax_rules;
drop policy if exists us_tax_rules_write  on public.us_tax_rules;
create policy us_tax_states_read  on public.us_tax_states for select to authenticated using (true);
create policy us_tax_rules_read   on public.us_tax_rules  for select to authenticated using (true);
create policy us_tax_states_write on public.us_tax_states for all to authenticated
  using (public.current_user_role() = 'owner') with check (public.current_user_role() = 'owner');
create policy us_tax_rules_write  on public.us_tax_rules  for all to authenticated
  using (public.current_user_role() = 'owner') with check (public.current_user_role() = 'owner');

-- Starting data, researched 3 Dec 2026 from state revenue department pages and
-- the Streamlined Sales Tax matrices. "on conflict do nothing": rerunning this
-- file never undoes an edit made on the Settings page.
insert into public.us_tax_states (state, name, has_sales_tax, registered, nexus_sales_usd, nexus_transactions, nexus_note, note) values
  ('AL', 'Alabama', true, false, 250000, null, 'Retail sales of goods into AL, prior calendar year', 'Research confidence: medium'),
  ('AZ', 'Arizona', true, false, 100000, null, 'Gross receipts from AZ sales, current or prior calendar year', 'Research confidence: high'),
  ('AR', 'Arkansas', true, false, 100000, 200, 'Current or prior calendar year, either test', 'Research confidence: medium'),
  ('CO', 'Colorado', true, false, 100000, null, 'Retail sales into CO, current or prior calendar year', 'Research confidence: medium'),
  ('CT', 'Connecticut', true, false, 100000, 200, 'BOTH tests: $100k AND 200 sales, 12 months to 30 Sept', 'Research confidence: high'),
  ('DC', 'District of Columbia', true, false, 100000, 200, 'Current or prior calendar year, either test', 'Research confidence: high'),
  ('FL', 'Florida', true, false, 100000, null, 'Taxable remote sales into FL, prior calendar year', 'Research confidence: medium'),
  ('GA', 'Georgia', true, false, 100000, 200, 'Current or prior calendar year, either test', 'Research confidence: high'),
  ('HI', 'Hawaii', true, false, 100000, 200, 'Current or prior calendar year, either test', 'Research confidence: medium'),
  ('ID', 'Idaho', true, false, 100000, null, 'Current or prior calendar year', 'Research confidence: high'),
  ('IL', 'Illinois', true, false, 100000, null, 'Prior 12 months, checked quarterly', 'Research confidence: high'),
  ('IN', 'Indiana', true, false, 100000, null, 'Current or prior calendar year', 'Research confidence: high'),
  ('NV', 'Nevada', true, false, 100000, 200, 'Current or prior calendar year, either test', 'Research confidence: medium'),
  ('NJ', 'New Jersey', true, false, 100000, 200, 'Current or prior calendar year, either test', 'Research confidence: high'),
  ('NM', 'New Mexico', true, false, 100000, null, 'Taxable receipts, prior calendar year', 'Research confidence: medium'),
  ('NY', 'New York', true, false, 500000, 100, 'BOTH tests: over $500k AND over 100 sales, prior 4 quarters', 'Research confidence: high'),
  ('NC', 'North Carolina', true, false, 100000, null, 'Current or prior calendar year', 'Research confidence: medium'),
  ('ND', 'North Dakota', true, false, 100000, null, 'Taxable sales, current or prior calendar year', 'Research confidence: medium'),
  ('OH', 'Ohio', true, false, 100000, 200, 'Current or prior calendar year, either test', 'Research confidence: high'),
  ('OK', 'Oklahoma', true, false, 100000, null, 'Taxable sales, current or prior calendar year', 'Research confidence: high'),
  ('PA', 'Pennsylvania', true, false, 100000, null, 'Prior calendar year', 'Research confidence: high'),
  ('RI', 'Rhode Island', true, false, 100000, 200, 'Prior calendar year, either test', 'Research confidence: medium'),
  ('SC', 'South Carolina', true, false, 100000, null, 'Current or prior calendar year', 'Research confidence: medium'),
  ('SD', 'South Dakota', true, false, 100000, null, 'Current or prior calendar year', 'Research confidence: high'),
  ('TN', 'Tennessee', true, false, 100000, null, 'Retail sales, previous 12 months', 'Research confidence: medium'),
  ('TX', 'Texas', true, false, 500000, null, 'Total TX revenue, previous 12 months', 'Research confidence: medium'),
  ('UT', 'Utah', true, false, 100000, null, 'Previous or current calendar year', 'Research confidence: high'),
  ('VT', 'Vermont', true, false, 100000, 200, 'Prior 4 quarters, either test', 'Research confidence: medium'),
  ('VA', 'Virginia', true, false, 100000, 200, 'Previous or current calendar year, either test', 'Research confidence: medium'),
  ('WA', 'Washington', true, false, 100000, null, 'Previous or current calendar year', 'Research confidence: high'),
  ('WV', 'West Virginia', true, false, 100000, 200, 'Previous or current calendar year, either test', 'Research confidence: low'),
  ('WI', 'Wisconsin', true, false, 100000, null, 'Previous or current calendar year', 'Research confidence: medium'),
  ('WY', 'Wyoming', true, false, 100000, null, 'Previous or current calendar year', 'Research confidence: medium'),
  ('CA', 'California', true, true, 500000, null, 'Goods delivered into CA, previous or current calendar year. Digital products count from 2027', 'Research confidence: high'),
  ('AK', 'Alaska', false, false, 100000, null, 'No state tax. Local taxes via ARSSTC, $100k statewide', 'Research confidence: medium'),
  ('DE', 'Delaware', false, false, null, null, 'No sales tax', 'Research confidence: high'),
  ('MT', 'Montana', false, false, null, null, 'No sales tax', 'Research confidence: high'),
  ('NH', 'New Hampshire', false, false, null, null, 'No sales tax', 'Research confidence: high'),
  ('OR', 'Oregon', false, false, null, null, 'No sales tax', 'Research confidence: high'),
  ('IA', 'Iowa', true, false, 100000, null, 'Current or previous calendar year', 'Research confidence: medium'),
  ('KS', 'Kansas', true, false, 100000, null, 'Current or previous calendar year', 'Research confidence: medium'),
  ('KY', 'Kentucky', true, false, 100000, 200, 'Current or previous calendar year, either test', 'Research confidence: high'),
  ('LA', 'Louisiana', true, false, 100000, null, 'Current or previous calendar year', 'Research confidence: high'),
  ('ME', 'Maine', true, false, 100000, null, 'Current or previous calendar year', 'Research confidence: medium'),
  ('MD', 'Maryland', true, false, 100000, 200, 'Current or previous calendar year, either test', 'Research confidence: high'),
  ('MA', 'Massachusetts', true, false, 100000, null, 'Current or previous calendar year', 'Research confidence: high'),
  ('MI', 'Michigan', true, false, 100000, 200, 'Previous calendar year, either test', 'Research confidence: medium'),
  ('MN', 'Minnesota', true, false, 100000, 200, 'Prior 12 months, either test', 'Research confidence: medium'),
  ('MS', 'Mississippi', true, false, 250000, null, 'Prior 12 months', 'Research confidence: medium'),
  ('MO', 'Missouri', true, false, 100000, null, 'Prior 12 months, checked quarterly', 'Research confidence: medium'),
  ('NE', 'Nebraska', true, false, 100000, 200, 'Current or previous calendar year, either test', 'Research confidence: medium')
on conflict (state) do nothing;

insert into public.us_tax_rules (state, from_date, hardware, saas, services, payments, saas_share, saas_rate_pct, source, note, checked_on) values
  ('AL', '1900-01-01', true, false, false, false, null, null, 'https://www.revenue.alabama.gov/wp-content/uploads/2021/12/810-6-1-.37-.pdf', 'Software: Remote access software: no rule, commonly not taxed. Grey area, watch. Set up: Separately stated set up and training not taxed.', '2026-12-03'),
  ('AZ', '1900-01-01', true, true, false, false, null, null, 'https://azdor.gov/transaction-privilege-tax', 'Software: Taxed as rental of software (TPT). Cities tax it too. Set up: Separately billed installation and training not taxed.', '2026-12-03'),
  ('AR', '1900-01-01', true, false, true, false, null, null, 'https://www.law.cornell.edu/regulations/arkansas/006-05-08-Ark-Code-R-SS-25', 'Software: Remote access software not taxed; downloads are. Set up: Installing computer hardware is taxed. Training not.', '2026-12-03'),
  ('CO', '1900-01-01', true, false, false, false, null, null, 'https://tax.colorado.gov/remote-sellers', 'Software: Not taxed by the state. Some home rule cities tax it. Set up: Separately stated set up and training not taxed.', '2026-12-03'),
  ('CT', '1900-01-01', true, true, true, false, null, 1, 'https://portal.ct.gov/drs/sales-tax/tax-information', 'Software: Business use software taxed at 1% (computer services). No local tax. Set up: Software set up taxed at 1% as computer services.', '2026-12-03'),
  ('DC', '1900-01-01', true, true, true, false, null, null, 'https://otr.cfo.dc.gov/page/taxable-and-non-taxable-services', 'Software: Taxed as data processing at 6%. Rate rises to 7% on 1 Oct 2027. Set up: Software set up counts as data processing. Training not.', '2026-12-03'),
  ('FL', '1900-01-01', true, false, true, false, null, null, 'https://floridarevenue.com/taxes/taxesfees/Pages/sales_tax.aspx', 'Software: Remote access software not taxed. Set up: Installation by the seller is part of the taxed price. Training not.', '2026-12-03'),
  ('GA', '1900-01-01', true, false, false, false, null, null, 'https://dor.georgia.gov/taxes/sales-use-tax', 'Software: SaaS not taxed. Set up: Separately stated set up and training not taxed.', '2026-12-03'),
  ('HI', '1900-01-01', true, true, true, true, null, null, 'https://tax.hawaii.gov/geninfo/get/', 'Software: General excise tax (GET) on almost all income, SaaS included, 4.5%. Set up: GET covers set up and training.', '2026-12-03'),
  ('ID', '1900-01-01', true, false, false, false, null, null, 'https://tax.idaho.gov/taxes/sales-use/', 'Software: Remote access software exempt since 2018. Set up: Separately stated set up and training not taxed.', '2026-12-03'),
  ('IL', '1900-01-01', true, false, false, false, null, null, 'https://tax.illinois.gov/research/publications/bulletins/fy-2026-12.html', 'Software: Not taxed by the state. Chicago charges a 15% lease tax on SaaS used in Chicago. Set up: Separately stated set up and training not taxed.', '2026-12-03'),
  ('IN', '1900-01-01', true, false, false, false, null, null, 'https://www.in.gov/dor/files/sib08.pdf', 'Software: Remote access software not taxed. Set up: Separately stated set up and training not taxed.', '2026-12-03'),
  ('NV', '1900-01-01', true, false, false, false, null, null, 'https://tax.nv.gov/', 'Software: SaaS not taxed. Set up: Separately stated set up and training not taxed.', '2026-12-03'),
  ('NJ', '1900-01-01', true, false, true, false, null, null, 'https://nj.gov/treasury/taxation/pdf/pubs/tb/tb72.pdf', 'Software: SaaS not taxed (TB-72). Set up: Hardware and software installation taxed. Training not.', '2026-12-03'),
  ('NM', '1900-01-01', true, true, true, true, null, null, 'https://www.tax.newmexico.gov/businesses/gross-receipts-overview/', 'Software: Gross receipts tax (GRT) covers SaaS and most services. Set up: GRT covers set up and training.', '2026-12-03'),
  ('NY', '1900-01-01', true, true, true, false, null, null, 'https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/computer_software.htm', 'Software: Prewritten software taxed however delivered, SaaS included. Set up: Installing hardware taxed. Separately stated training not.', '2026-12-03'),
  ('NC', '1900-01-01', true, false, true, false, null, null, 'https://www.ncdor.gov/taxes-forms/sales-and-use-tax', 'Software: Remote access software not taxed. Set up: Installing hardware taxed. Separately stated training not.', '2026-12-03'),
  ('ND', '1900-01-01', true, false, false, false, null, null, 'https://www.tax.nd.gov/business/sales-and-use-tax', 'Software: SaaS not taxed. Set up: Separately stated set up and training not taxed.', '2026-12-03'),
  ('OH', '1900-01-01', true, true, true, false, null, null, 'https://codes.ohio.gov/ohio-revised-code/section-5739.01', 'Software: Taxed when bought for business use (computer services). Set up: Installing hardware taxed. Separately stated training not.', '2026-12-03'),
  ('OK', '1900-01-01', true, false, false, false, null, null, 'https://oklahoma.gov/tax/businesses/sales-use-tax.html', 'Software: SaaS not taxed. Set up: Separately stated installation and training not taxed.', '2026-12-03'),
  ('PA', '1900-01-01', true, true, true, false, null, null, 'https://www.pa.gov/agencies/revenue/resources/tax-types-and-information/sales-use-and-hotel-occupancy-tax/canned-computer-software-digital-goods', 'Software: Canned software taxed however accessed, SaaS included. Set up: Installation with a hardware sale taxed. Training likely not.', '2026-12-03'),
  ('RI', '1900-01-01', true, true, false, false, null, null, 'https://tax.ri.gov/tax-sections/sales-excise-taxes', 'Software: Hosted software taxed at 7% since Oct 2018. Set up: Separately stated set up and training not taxed.', '2026-12-03'),
  ('SC', '1900-01-01', true, true, false, false, null, null, 'https://dor.sc.gov/resources-site/lawandpolicy/Advisory%20Opinions/PLR20-1.pdf', 'Software: Revenue rulings treat SaaS as a taxed communication service. Set up: Separately stated installation and training not taxed.', '2026-12-03'),
  ('SD', '1900-01-01', true, true, true, false, null, null, 'https://dor.sd.gov/businesses/taxes/sales-use-tax/', 'Software: SaaS and most services taxed. State rate back to 4.5% on 1 Jul 2027. Set up: Set up, installation and training are taxed services.', '2026-12-03'),
  ('TN', '1900-01-01', true, true, true, false, null, null, 'https://www.tn.gov/revenue/taxes/sales-and-use-tax.html', 'Software: Remote access software used in TN is taxed. Set up: Installing hardware and configuring software taxed. Training not.', '2026-12-03'),
  ('TX', '1900-01-01', true, true, false, false, 0.8, null, 'https://comptroller.texas.gov/taxes/publications/96-259.php', 'Software: Taxed as data processing on 80% of the price. A proposed rule (Nov 2026) may end this; not adopted yet. Set up: Separately stated training not taxed. Check hardware installation.', '2026-12-03'),
  ('UT', '1900-01-01', true, true, true, false, null, null, 'https://tax.utah.gov/forms/pubs/pub-64.pdf', 'Software: Remote access software used in Utah is taxed. Set up: Installing hardware taxed. Separately stated training not.', '2026-12-03'),
  ('VT', '1900-01-01', true, false, false, false, null, null, 'https://tax.vermont.gov/business-and-corp/sales-and-use-tax/prewritten-computer-software', 'Before the change. Separately stated training not taxed.', '2026-12-03'),
  ('VT', '2024-07-01', true, true, false, false, null, null, 'https://tax.vermont.gov/business-and-corp/sales-and-use-tax/prewritten-computer-software', 'SaaS taxed from 1 Jul 2024. SaaS taxed from 1 Jul 2024.', '2026-12-03'),
  ('VA', '1900-01-01', true, false, false, false, null, null, 'https://www.tax.virginia.gov/retail-sales-and-use-tax', 'Software: SaaS not taxed. 2026 bill to tax digital services died. Set up: Separately stated installation and training not taxed.', '2026-12-03'),
  ('WA', '1900-01-01', true, true, false, false, null, null, 'https://dor.wa.gov/taxes-rates/information-technology-services', 'Before the change. IT services (install, configure, support, training) taxed from 1 Oct 2025.', '2026-12-03'),
  ('WA', '2025-10-01', true, true, true, false, null, null, 'https://dor.wa.gov/taxes-rates/information-technology-services', 'ESSB 5814: IT services (set up, configure, training) taxed from 1 Oct 2025. Remote access software is a taxed digital product.', '2026-12-03'),
  ('WV', '1900-01-01', true, true, true, false, null, null, 'https://code.wvlegislature.gov/pdf/11-15B/', 'Software: Prewritten software taxed however delivered. Guidance thin. Set up: Services taxed unless exempt; set up likely taxed.', '2026-12-03'),
  ('WI', '1900-01-01', true, false, true, false, null, null, 'https://www.revenue.wi.gov/Pages/FAQS/pcs-computer.aspx', 'Software: Remote access SaaS not taxed. Downloads are. Set up: Installing hardware and software taxed. Training not.', '2026-12-03'),
  ('WY', '1900-01-01', true, false, true, false, null, null, 'https://revenue.wyo.gov/divisions/excise-tax-division', 'Software: SaaS not taxed. Set up: Installing goods is a taxed service. Training not.', '2026-12-03'),
  ('CA', '1900-01-01', true, false, false, false, null, null, 'https://cdtfa.ca.gov/industry/retailers-and-purchasers-of-digital-products/', 'Before the change. Separately stated installation and training not taxed.', '2026-12-03'),
  ('CA', '2027-01-01', true, true, false, false, null, null, 'California SB 122 (2026), CDTFA digital products page', 'Software (SaaS) taxed from 1 Jan 2027. Not taxed until 31 Dec 2026. SB 122 taxes it from 1 Jan 2027.', '2026-12-03'),
  ('AK', '1900-01-01', false, false, false, false, null, null, 'https://arsstc.org/business-sellers/', 'Software: No state tax. Some local towns tax via ARSSTC. Set up: Local only.', '2026-12-03'),
  ('DE', '1900-01-01', false, false, false, false, null, null, 'https://revenue.delaware.gov/', 'Software: No sales tax. Set up:', '2026-12-03'),
  ('MT', '1900-01-01', false, false, false, false, null, null, 'https://mtrevenue.gov/', 'Software: No sales tax. Set up:', '2026-12-03'),
  ('NH', '1900-01-01', false, false, false, false, null, null, 'https://www.revenue.nh.gov/', 'Software: No sales tax. Set up:', '2026-12-03'),
  ('OR', '1900-01-01', false, false, false, false, null, null, 'https://www.oregon.gov/dor/', 'Software: No sales tax. Set up:', '2026-12-03'),
  ('IA', '1900-01-01', true, false, false, false, null, null, 'https://revenue.iowa.gov/taxes/tax-guidance/sales-use-excise-tax/taxation-specified-digital-products-software-and-related-services', 'Software: Taxed at 6%, but exempt for a business using it only for business (commercial enterprise). Get an exemption certificate. Set up: Set up for SaaS exempt for businesses. Hardware install likely taxed. Training not.', '2026-12-03'),
  ('KS', '1900-01-01', true, false, true, false, null, null, 'https://www.ksrevenue.gov/', 'Software: Remote access software not taxed. Downloads are. Set up: Labor to install hardware or software taxed. Training not.', '2026-12-03'),
  ('KY', '1900-01-01', true, true, true, false, null, null, 'https://revenue.ky.gov/News/Publications/Sales%20Tax%20Newsletters/Sales%20Tax%20Facts%202023%20-%20June.pdf', 'Software: Software access services taxed at 6% since 2023. No business exemption. Set up: Installing hardware taxed. Training likely not.', '2026-12-03'),
  ('LA', '1900-01-01', true, false, false, false, null, null, 'https://dam.ldr.la.gov/lawspolicies/Digital%20Products%20Guidance%2011.20.25(r).pdf', 'Before the change. Separately stated training and support not taxed.', '2026-12-03'),
  ('LA', '2025-01-01', true, true, false, false, null, null, 'https://revenue.louisiana.gov/tax-education-and-faqs/faqs/digital-products/Louisiana-Sales-Tax-Expansion-to-Diigtal-Products-and-Services/', 'Digital products and software access taxed from 1 Jan 2025. Taxed at state and parish level from 1 Jan 2025. State guidance names POS software.', '2026-12-03'),
  ('ME', '1900-01-01', true, false, false, false, null, null, 'https://www.maine.gov/revenue/taxes/sales-use-service-provider-tax', 'Software: Remote access software not taxed. Set up: Separately stated installation and training not taxed.', '2026-12-03'),
  ('MD', '1900-01-01', true, true, false, false, null, null, 'https://www.marylandcomptroller.gov/legal-library/tb-30-jun-2025.html', 'Before the change. Software installation taxed at 3% (the table charges the local rate; fix before registering). Training not.', '2026-12-03'),
  ('MD', '2025-07-01', true, true, true, false, null, 3, 'https://www.marylandcomptroller.gov/legal-library/tb-30-jun-2025.html', 'Business SaaS and IT services at 3% from 1 Jul 2025. Business SaaS taxed at 3% from 1 Jul 2025 (was 6%).', '2026-12-03'),
  ('MA', '1900-01-01', true, true, false, false, null, null, 'https://www.mass.gov/regulations/830-CMR-64h13-computer-industry-services-and-products', 'Software: Remote access software taxed. Multi state buyers can apportion. Set up: Separately stated installation and training not taxed.', '2026-12-03'),
  ('MI', '1900-01-01', true, false, false, false, null, null, 'https://www.michigan.gov/taxes/business-taxes/sales-use-tax', 'Software: Remote access software not taxed. Set up: Separately stated installation and training not taxed.', '2026-12-03'),
  ('MN', '1900-01-01', true, false, true, false, null, null, 'https://www.revenue.state.mn.us/sites/default/files/2023-01/FS134.pdf', 'Software: Remote access software not taxed. Bills to change this keep returning. Set up: First time set up of hardware or software taxed. Training not.', '2026-12-03'),
  ('MS', '1900-01-01', true, false, true, false, null, null, 'https://www.dor.ms.gov/sites/default/files/72-23-12%20Computer%20Software%20DPP%20Notice%20.pdf', 'Software: Software hosted outside Mississippi not taxed (SB 2449, 2023). Set up: Software services done in Mississippi taxed, incl. set up and training.', '2026-12-03'),
  ('MO', '1900-01-01', true, false, false, false, null, null, 'https://dor.mo.gov/taxation/business/tax-types/sales-use/', 'Software: Remote access and downloaded software not taxed. Set up: Separately stated installation and training not taxed.', '2026-12-03'),
  ('NE', '1900-01-01', true, false, true, false, null, null, 'https://revenue.nebraska.gov/about/frequently-asked-questions/nebraska-sales-and-use-tax-faqs', 'Software: Remote access software not taxed (Reg 1-088). Set up: Installation and training taxed when the seller sold the hardware or software.', '2026-12-03')
on conflict (state, from_date) do nothing;
