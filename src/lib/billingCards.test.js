import { describe, it, expect } from 'vitest';
import {
  shopperReferenceFor, cardSetupReference, cardSetupIdFromReference, cardLabel,
  nextAttemptDate, cardForScope, newCards, tokenHint, consentText, MAX_ATTEMPTS,
} from '../../supabase/functions/_shared/billingCards.ts';
import { storeCardFields } from '../../supabase/functions/_shared/adyen.ts';
import { autopayChip } from './billingCards.js';

const CO = '7ec5b68b-348f-436a-875b-bad043d061c2';
const LOC = '1a2b3c4d-0000-4000-8000-000000000001';

describe('who owns the card', () => {
  it('is the location when there is one, else the company', () => {
    expect(shopperReferenceFor(CO, LOC)).toBe(`servos-loc-${LOC}`);
    expect(shopperReferenceFor(CO, null)).toBe(`servos-co-${CO}`);
  });
  it('reads a set up reference back, and nothing else', () => {
    expect(cardSetupIdFromReference(cardSetupReference(CO))).toBe(CO);
    expect(cardSetupIdFromReference(`inv-${CO}`)).toBeNull();
    expect(cardSetupIdFromReference('card-nope')).toBeNull();
  });
  it('asks Adyen to store the card for later charges with the customer away', () => {
    expect(storeCardFields('servos-co-x')).toEqual({
      shopperReference: 'servos-co-x', storePaymentMethodMode: 'enabled', recurringProcessingModel: 'UnscheduledCardOnFile',
    });
  });
});

describe('retries', () => {
  it('tries on the billing day, day 3 and day 7, then stops', () => {
    expect(nextAttemptDate(1, '2026-11-01')).toBe('2026-11-04');
    expect(nextAttemptDate(2, '2026-11-04')).toBe('2026-11-08');
    expect(nextAttemptDate(MAX_ATTEMPTS, '2026-11-08')).toBeNull();
  });
  it('crosses a month end', () => {
    expect(nextAttemptDate(1, '2026-11-29')).toBe('2026-12-02');
  });
});

describe('which card pays', () => {
  const cards = [
    { id: 'co', company_id: CO, location_id: null, active: true },
    { id: 'loc', company_id: CO, location_id: LOC, active: true },
    { id: 'old', company_id: CO, location_id: 'other', active: false },
  ];
  it('the location card first, then the company card', () => {
    expect(cardForScope(cards, CO, LOC).id).toBe('loc');
    expect(cardForScope(cards, CO, 'another-site').id).toBe('co');
    expect(cardForScope(cards, CO, null).id).toBe('co');
  });
  it('never a removed card, nor another company', () => {
    expect(cardForScope(cards.filter(c => c.id === 'old'), CO, 'other')).toBeNull();
    expect(cardForScope(cards, 'someone-else', LOC)).toBeNull();
    expect(cardForScope(cards, null, LOC)).toBeNull();
  });
});

describe('the card just added', () => {
  it('is the one Adyen holds that we have not recorded', () => {
    const got = newCards([{ id: 'A' }, { id: 'B' }], ['A']);
    expect(got.map(c => c.id)).toEqual(['B']);
  });
  it('the webhook hint wins when there are several new ones', () => {
    const got = newCards([{ id: 'B' }, { id: 'C' }], [], 'B');
    expect(got[got.length - 1].id).toBe('B');
  });
  it('nothing new means nothing to save', () => {
    expect(newCards([{ id: 'A' }], ['A'])).toEqual([]);
  });
  it('takes the hint from either webhook field', () => {
    expect(tokenHint({ additionalData: { 'tokenization.storedPaymentMethodId': 'T1' } })).toBe('T1');
    expect(tokenHint({ additionalData: { 'recurring.recurringDetailReference': 'R1' } })).toBe('R1');
    expect(tokenHint({})).toBeNull();
  });
});

describe('words', () => {
  it('names a card plainly', () => {
    expect(cardLabel({ brand: 'visa', last4: '4242' })).toBe('Visa ending 4242');
    expect(cardLabel({ brand: 'mc', last4: '1111' })).toBe('Mastercard ending 1111');
    expect(cardLabel(null)).toBe('');
  });
  it('the consent names the business', () => {
    expect(consentText('ServOS')).toMatch(/^I authorise ServOS to save this card/);
  });
  it('autopay chips', () => {
    expect(autopayChip({ autopay_status: 'refused', autopay_next_at: '2026-11-04' }).text).toBe('Card declined, retry 04/11/2026');
    expect(autopayChip({ autopay_status: 'authorised' }).kind).toBe('ok');
    expect(autopayChip({ autopay_status: 'no_card' })).toBeNull();
  });
});
