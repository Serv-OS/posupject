import { describe, it, expect, vi } from 'vitest';
vi.mock('../lib/supabase', () => ({ supabase: {} }));
import { guideLink, isGuide } from './GuidesPanel.jsx';

describe('user guides', () => {
  it('finds the doc link in the description', () => {
    expect(guideLink({ description: 'https://docs.google.com/document/d/abc/edit?usp=sharing' })).toBe('https://docs.google.com/document/d/abc/edit?usp=sharing');
    expect(guideLink({ description: 'See https://x.test/a then' })).toBe('https://x.test/a');
    expect(guideLink({ description: 'no link' })).toBe(null);
    expect(guideLink({})).toBe(null);
  });
  it('a guide carries the guide label', () => {
    expect(isGuide({ labels: ['guide'] })).toBe(true);
    expect(isGuide({ labels: ['bug'] })).toBe(false);
    expect(isGuide({})).toBe(false);
  });
});
