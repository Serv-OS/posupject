import { describe, it, expect } from 'vitest';
import { Children, Fragment, isValidElement, createElement as h } from 'react';
import { optionsFrom, filterOptions } from './searchSelect';

const R = { Children, Fragment, isValidElement };

describe('searchable drop down', () => {
  const kids = [
    h('option', { key: 0, value: '' }, '— None —'),
    [h('option', { key: 1, value: 'a' }, 'Jarltech'), h('option', { key: 2, value: 'b' }, 'Sunmi')],
    h(Fragment, { key: 3 }, h('option', { value: 7 }, 'Count: ', 7)),
    h('optgroup', { key: 4, label: 'Hardware' }, h('option', { value: 'k' }, '22" KDS'), h('option', { value: 'p', disabled: true }, 'Printer')),
    false,
    h('option', { key: 5, hidden: true, value: 'x' }, 'Hidden'),
  ];
  it('reads options, arrays, fragments, groups; values are strings', () => {
    const o = optionsFrom(kids, R);
    expect(o.map(x => x.header ? `#${x.label}` : `${x.value}=${x.label}`)).toEqual(['=— None —', 'a=Jarltech', 'b=Sunmi', '7=Count: 7', '#Hardware', 'k=22" KDS', 'p=Printer']);
    expect(o.find(x => x.value === 'p').disabled).toBe(true);
  });
  it('filters by every word, keeps the group header for a match', () => {
    const o = optionsFrom(kids, R);
    expect(filterOptions(o, 'sun').map(x => x.label)).toEqual(['Sunmi']);
    expect(filterOptions(o, 'hardware kds').map(x => x.label)).toEqual(['Hardware', '22" KDS']);
    expect(filterOptions(o, '').length).toBe(o.length);
    expect(filterOptions(o, 'zzz')).toEqual([]);
  });
});
