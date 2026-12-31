import { describe, it, expect } from 'vitest';
import { groupRun, unitAmounts, unitHallInvoices, unitShareOwed, nextRun } from '../../supabase/functions/_shared/hallBilling.ts';

// The spec's worked example: Harbour Food Hall pays for Pizza Co, Burger Bros
// and Harbour Bar at £89 a month each.
const line = (unit, starts_on, extra = {}) => ({
  name: 'ServOS Software License - Grow', qty: 1, unit_price: 89, tax_rate: 20,
  unit_location_id: unit, unit_name: { pz: 'Pizza Co', bb: 'Burger Bros', hb: 'Harbour Bar' }[unit], starts_on, ...extra,
});

describe('food hall monthly bill', () => {
  it('first bill charges the part month from go live (22 of 31 days)', () => {
    const { bill, saved } = groupRun([line('pz', '2027-01-10'), line('bb', '2027-01-10')], '2027-01-10', 'monthly', 1);
    expect(bill.map(b => b.unit_price)).toEqual([63.16, 63.16]);
    expect(bill[0].name).toBe('Pizza Co · ServOS Software License - Grow (10 Jan to 31 Jan)');
    expect(saved.every(l => l.billed_once)).toBe(true);
    expect(nextRun('2027-01-10', 'monthly', 1)).toBe('2027-02-01');
  });

  it('February: every live unit in full, a unit live on the 1st in full', () => {
    const lines = [line('pz', '2027-01-10', { billed_once: true }), line('bb', '2027-01-10', { billed_once: true }), line('hb', '2027-02-01')];
    const { bill } = groupRun(lines, '2027-02-01', 'monthly', 1);
    expect(bill.map(b => b.unit_price)).toEqual([89, 89, 89]);
    expect(bill.reduce((s, b) => s + b.unit_price, 0)).toBe(267);
    expect(bill[2].name).toBe('Harbour Bar · ServOS Software License - Grow');
  });

  it('a unit live after the last bill pays the missed part, then the month', () => {
    const { bill, saved } = groupRun([line('pz', '2027-01-10', { billed_once: true }), line('hb', '2027-01-15')], '2027-02-01', 'monthly', 1);
    expect(bill.map(b => [b.unit_location_id, b.unit_price])).toEqual([['pz', 89], ['hb', 48.81], ['hb', 89]]);
    expect(bill[1].name).toContain('(15 Jan to 31 Jan)');
    expect(saved[1].billed_once).toBe(true);
    // the catch up happens once
    const again = groupRun(saved, '2027-03-01', 'monthly', 1);
    expect(again.bill.map(b => b.unit_price)).toEqual([89, 89]);
  });

  it('a unit not live yet is left out and kept', () => {
    const { bill, saved } = groupRun([line('pz', '2027-01-10', { billed_once: true }), line('hb', null), line('bb', '2027-03-05')], '2027-02-01', 'monthly', 1);
    expect(bill).toHaveLength(1);
    expect(saved).toHaveLength(3);
    expect(saved[1].billed_once).toBeUndefined();
  });

  it('a unit that stops pays up to the day before, then nothing', () => {
    const l = line('bb', '2027-01-01', { billed_once: true, ends_on: '2027-03-15' });
    expect(groupRun([l], '2027-03-01', 'monthly', 1).bill[0].unit_price).toBe(40.19);   // 14 of 31 days
    expect(groupRun([l], '2027-04-01', 'monthly', 1).bill).toHaveLength(0);
  });

  it('hall wide lines come after the units', () => {
    const lines = [{ name: 'HubRise', unit_price: 30, starts_on: '2027-01-01', billed_once: true }, line('pz', '2027-01-01', { billed_once: true })];
    const { bill } = groupRun(lines, '2027-02-01', 'monthly', 1);
    expect(bill.map(b => b.name)).toEqual(['Pizza Co · ServOS Software License - Grow', 'HubRise']);
  });
});

describe('each unit on a hall invoice', () => {
  const inv = {
    id: 'i1', invoice_number: 1050, company_id: 'hall', status: 'sent', issue_date: '2027-02-01', due_date: '2027-02-15',
    total: 320.4, amount_paid: 0, currency: 'GBP', unit_location_ids: ['pz', 'bb', 'hb'], unit_amounts: { pz: 106.8, bb: 106.8, hb: 106.8 },
  };
  it('unit amounts include tax', () => {
    expect(unitAmounts([{ unit_location_id: 'pz', qty: 1, unit_price: 89, tax_rate: 20 }, { unit_location_id: null, unit_price: 300 }])).toEqual({ pz: 106.8 });
  });
  it('a unit sees only its own part, paid by the hall, no pay button', () => {
    const rows = unitHallInvoices([inv, { ...inv, id: 'i2', unit_location_ids: ['bb'] }], 'pz', () => 'Harbour Food Hall', ['sent', 'paid'], '2027-02-10');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ number: 'INV-1050 paid by Harbour Food Hall', total: 106.8, balance: 0, pay_url: null, status: 'open' });
    expect(unitHallInvoices([inv], 'pz', () => 'Harbour Food Hall', ['sent'], '2027-02-20')[0].status).toBe('overdue');
  });
  it('a unit owes its share of what is left', () => {
    expect(unitShareOwed(inv, 'pz', 320.4)).toBe(106.8);
    expect(unitShareOwed(inv, 'pz', 160.2)).toBe(53.4);
    expect(unitShareOwed(inv, 'zz', 160.2)).toBe(0);
  });
});

import { splitHallRows, billingByVenue } from '../../supabase/functions/_shared/servosPlan.ts';

describe('food hall units reach ServOS as venues', () => {
  const codes = new Map([['pz', 'SV-1101'], ['bb', 'SV-1102']]);
  it('splits the hall schedule into one plan row per live unit', () => {
    const sched = { id: 's', active: true, is_group: true, currency: 'GBP', location: null, lines: [
      { name: 'ServOS Software License - Grow', unit_price: 199, unit_location_id: 'pz', starts_on: '2027-01-10' },
      { name: 'ServOS Software License - Start', unit_price: 99, unit_location_id: 'bb', starts_on: null },
    ] };
    const { rows } = splitHallRows([sched, { id: 'x', active: true, location: { venue_code: 'SV-9' }, lines: [] }], [], codes, '2027-02-01');
    expect(rows.map(r => r.location?.venue_code)).toEqual(['SV-1101', 'SV-9']);
    expect(rows[0].lines).toHaveLength(1);
  });
  it('splits a won hall quote per unit', () => {
    const q = { quote_number: 1050, location: null, lines: [{ name: 'A', unit_location_id: 'pz' }, { name: 'B', unit_location_id: 'bb' }, { name: 'Setup' }] };
    const { quotes } = splitHallRows([], [q], codes, '2027-02-01');
    expect(quotes.map(x => x.location.venue_code)).toEqual(['SV-1101', 'SV-1102']);
  });
  it('warns every unit on an overdue hall bill, its own share, no pay link', () => {
    const locs = [{ id: 'pz', company_id: 'pzco', venue_code: 'SV-1101' }, { id: 'hb', company_id: 'hbco', venue_code: 'SV-1103' }];
    const inv = { id: 'i', company_id: 'hall', location_id: null, status: 'sent', due_date: '2027-02-15', total: 320.4, amount_paid: 0, currency: 'GBP', public_token: 'abcdefgh12', unit_location_ids: ['pz', 'bb'], unit_amounts: { pz: 106.8, bb: 213.6 } };
    const out = billingByVenue(locs, [inv], '2027-03-01');
    expect(out.get('SV-1101')).toMatchObject({ overdue_since: '2027-02-15', overdue_amount: 106.8, pay_path: null });
    expect(out.get('SV-1103').overdue_since).toBe(null);
  });
});
