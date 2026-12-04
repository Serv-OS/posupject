import { describe, it, expect } from 'vitest';
import { customerHostRedirect } from './customerHost';
describe('billing.serv-os.app shows customer pages only', () => {
  it('the bare address and staff pages go to the billing account', () => {
    expect(customerHostRedirect('billing.serv-os.app', '/')).toBe('/account');
    expect(customerHostRedirect('billing.serv-os.app', '/companies')).toBe('/account');
    expect(customerHostRedirect('billing.serv-os.app', '/bank/callback')).toBe('/account');
  });
  it('customer pages stay', () => {
    for (const p of ['/account', '/i/abc', '/q/abc', '/c/abc', '/card/abc', '/f/form', '/book/x', '/onboarding/t', '/u/tok.sig']) {
      expect(customerHostRedirect('billing.serv-os.app', p)).toBeNull();
    }
  });
  it('the staff address is untouched', () => {
    expect(customerHostRedirect('crm.serv-os.app', '/')).toBeNull();
    expect(customerHostRedirect('posupject.vercel.app', '/')).toBeNull();
  });
});
