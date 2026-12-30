import { describe, it, expect } from 'vitest';
import { groupForOrder, regionOfQuote, codeFor, quoteAddress, poTotals } from './orderHardware';

const suppliers = [{ id: 'sun', name: 'Sunmi' }, { id: 'jar', name: 'Jarltech' }, { id: 'amz', name: 'Amazon' }, { id: 'ros', name: 'Rosper' }];
const products = [
  { id: 'd3', name: 'Sunmi D3 Pro', track_inventory: true, supplier_id: 'sun', sku: 'P01270001', sku_us: 'P01270026', cost_price: 300, cost_tax_rate: 20 },
  { id: 'kds', name: 'ServOS 22" KDS', track_inventory: true, supplier_id: 'jar', supplier_id_us: 'ros', sku: 'P11050010', cost_price: 250 },
  { id: 'arm', name: 'KDS Mounting Arm', track_inventory: true, supplier_id: 'amz', sku: 'https://www.amazon.co.uk/dp/B0CKPC6YM3', cost_price: 20 },
  { id: 'sub', name: 'ServOS subscription', track_inventory: false },
];
const lines = [
  { product_id: 'd3', qty: 1, billing_type: 'one_off' },
  { product_id: 'd3', qty: 1, billing_type: 'one_off' },
  { product_id: 'kds', qty: 1, billing_type: 'one_off' },
  { product_id: 'arm', qty: 1, billing_type: 'one_off' },
  { product_id: 'sub', qty: 1, billing_type: 'monthly' },
];

describe('order hardware from a quote', () => {
  it('UK: groups by supplier, merges the same product, skips non hardware', () => {
    const { groups, missing } = groupForOrder({ lines, products, suppliers, region: 'UK' });
    expect(groups.map(g => g.supplier.name)).toEqual(['Sunmi', 'Jarltech', 'Amazon']);
    expect(groups[0].lines[0]).toMatchObject({ product_name: 'Sunmi D3 Pro', qty: 2, code: 'P01270001', unit_cost: 300, tax_rate: 20 });
    expect(groups[2].lines[0]).toMatchObject({ code: '', link: 'https://www.amazon.co.uk/dp/B0CKPC6YM3' });
    expect(missing).toEqual([]);
  });
  it('US: uses US suppliers and codes, flags what has no US supplier', () => {
    const { groups, missing } = groupForOrder({ lines, products, suppliers, region: 'US' });
    expect(groups.map(g => g.supplier.name)).toEqual(['Rosper']);
    expect(groups[0].lines[0]).toMatchObject({ code: '', tax_rate: 0 });
    expect(missing).toEqual([{ name: 'Sunmi D3 Pro', qty: 2 }, { name: 'KDS Mounting Arm', qty: 1 }]);
  });
  it('region, codes, address, totals', () => {
    expect(regionOfQuote({ currency: 'USD' })).toBe('US');
    expect(regionOfQuote({})).toBe('UK');
    expect(codeFor(products[0], 'US').code).toBe('P01270026');
    expect(quoteAddress({ name: 'Doncaster', address: '1 High St', postcode: 'DN1 1AA' }, { name: 'Co', address: 'x' })).toBe('Doncaster\n1 High St\nDN1 1AA');
    expect(quoteAddress({ name: 'Site' }, { name: 'Co', city: 'Leeds' })).toBe('Co\nLeeds');
    expect(poTotals([{ unit_cost: 300, qty: 2, tax_rate: 20 }])).toEqual({ subtotal: 600, tax: 120, total: 720 });
  });
});
