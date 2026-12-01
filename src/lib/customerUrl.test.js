import { describe, it, expect } from 'vitest';
import { customerBase } from './customerUrl';
describe('customer links', () => {
  it('live staff pages send billing.serv-os.app', () => {
    expect(customerBase('https://crm.serv-os.app')).toBe('https://billing.serv-os.app');
    expect(customerBase('https://posupject.vercel.app')).toBe('https://billing.serv-os.app');
  });
  it('local testing keeps its own address', () => {
    expect(customerBase('http://localhost:5173')).toBe('http://localhost:5173');
  });
});
