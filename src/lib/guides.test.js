import { describe, it, expect } from 'vitest';
import { slug, toc, readMinutes, matches, wrapSelection, insertBlock, htmlToMarkdown } from './guides';

// A tiny fake DOM: el('P', {style}, ...children); strings are text nodes.
const txt = (t) => ({ nodeType: 3, nodeName: '#text', textContent: t, childNodes: [] });
const el = (name, attrs = {}, ...kids) => {
  const childNodes = kids.map(k => (typeof k === 'string' ? txt(k) : k));
  return {
    nodeType: 1, nodeName: name, childNodes, getAttribute: (a) => attrs[a] ?? null,
    get textContent() { return childNodes.map(c => c.textContent).join(''); },
  };
};

describe('guides helpers', () => {
  it('slug', () => {
    expect(slug('Step 2: Pay the team')).toBe('step-2-pay-the-team');
    expect(slug('!!!')).toBe('section');
  });

  it('toc reads ## and ### headings, skips code, dedupes', () => {
    const md = '# Title\n## Before you start\ntext\n```\n## not me\n```\n### **Step 1**\n## Before you start';
    expect(toc(md)).toEqual([
      { level: 2, text: 'Before you start', id: 'before-you-start' },
      { level: 3, text: 'Step 1', id: 'step-1' },
      { level: 2, text: 'Before you start', id: 'before-you-start-2' },
    ]);
  });

  it('reading time', () => {
    expect(readMinutes('')).toBe(1);
    expect(readMinutes(Array(600).fill('word').join(' '))).toBe(3);
  });

  it('search needs every word, across body and module', () => {
    const g = { title: 'Run payroll', summary: '', body: 'Approve timesheets first', tags: ['weekly'] };
    expect(matches(g, 'Payroll', 'approve timesheets')).toBe(true);
    expect(matches(g, 'Payroll', 'weekly payroll')).toBe(true);
    expect(matches(g, 'Payroll', 'refund')).toBe(false);
    expect(matches(g, 'Payroll', '')).toBe(true);
  });

  it('wrap and insert', () => {
    expect(wrapSelection('pay now', 0, 3, '**')).toEqual({ value: '**pay** now', start: 2, end: 5 });
    expect(wrapSelection('', 0, 0, '**').value).toBe('**text**');
    expect(insertBlock('Intro', 5, '## Step').value).toBe('Intro\n\n## Step\n\n');
    expect(insertBlock('', 0, '## Step').value).toBe('## Step\n\n');
  });

  it('turns Google Docs HTML into markdown', () => {
    const doc = el('BODY', {},
      el('B', { style: 'font-weight:normal' },
        el('H1', {}, el('SPAN', {}, 'Payroll')),
        el('P', {}, el('SPAN', {}, 'Open '), el('SPAN', { style: 'font-weight:700' }, 'Payroll'), el('SPAN', {}, ' in the Back Office.')),
        el('OL', {},
          el('LI', {}, el('P', {}, el('SPAN', {}, 'Approve timesheets'))),
          el('LI', {}, el('P', {}, el('SPAN', {}, 'Press Run')),
            el('UL', {}, el('LI', {}, el('SPAN', {}, 'Check the totals'))))),
        el('P', {}, el('A', { href: 'https://x.test' }, 'Help')),
      ));
    expect(htmlToMarkdown(doc)).toBe(
      '## Payroll\n\nOpen **Payroll** in the Back Office.\n\n1. Approve timesheets\n2. Press Run\n   - Check the totals\n\n[Help](https://x.test)');
  });
});
