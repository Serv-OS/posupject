// A drop down you can search (Peter, 30 Dec 2026: "where ever there is a drop
// down you should be able to search the drop down"). It takes the SAME props
// and <option>/<optgroup> children as a native <select>, and calls onChange
// with an event-like { target: { value } }, so every <select> in the CRM was
// swapped for it without touching the code around it.
import { Children, Fragment, isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search } from 'lucide-react';
import { optionsFrom, filterOptions } from '../lib/searchSelect';

export { optionsFrom, filterOptions };

const SEARCH_FROM = 6; // a search box once a list has this many choices

export default function SearchSelect({
  value, defaultValue, onChange, disabled, required, className = '', style, title, id, name,
  autoFocus, onBlur, onFocus, children, ...rest
}) {
  const controlled = value !== undefined;
  const [inner, setInner] = useState(defaultValue ?? '');
  const current = String((controlled ? value : inner) ?? '');
  const options = useMemo(() => optionsFrom(children, { Children, Fragment, isValidElement }), [children]);
  const selected = options.find(o => !o.header && o.value === current) || options.find(o => !o.header);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  const pop = useRef(null);
  const searchRef = useRef(null);
  const listRef = useRef(null);

  const shown = useMemo(() => filterOptions(options, query), [options, query]);
  const pickable = shown.filter(o => !o.header && !o.disabled);
  const showSearch = options.filter(o => !o.header).length >= SEARCH_FROM;

  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom;
    const up = below < 260 && r.top > below;
    setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 220) - 8)), width: Math.max(r.width, 220), top: up ? undefined : r.bottom + 4, bottom: up ? window.innerHeight - r.top + 4 : undefined, maxH: Math.max(160, Math.min(340, (up ? r.top : below) - 16)) });
  };
  useLayoutEffect(() => { if (open) place(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (!btn.current?.contains(e.target) && !pop.current?.contains(e.target)) close(false); };
    const onMove = (e) => { if (pop.current?.contains(e.target)) return; place(); };
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('touchstart', onDoc, true);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      document.removeEventListener('mousedown', onDoc, true);
      document.removeEventListener('touchstart', onDoc, true);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open]);
  useEffect(() => { if (open) setTimeout(() => (showSearch ? searchRef.current : listRef.current)?.focus(), 0); }, [open]);
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector(`[data-i="${active}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  const openList = () => {
    if (disabled) return;
    setQuery('');
    const i = options.filter(o => !o.header && !o.disabled).findIndex(o => o.value === current);
    setActive(Math.max(0, i));
    setOpen(true);
  };
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); };
  const choose = (o) => {
    if (!o || o.disabled || o.header) return;
    if (!controlled) setInner(o.value);
    close();
    if (o.value !== current) {
      const target = { value: o.value, name, id };
      onChange?.({ target, currentTarget: target, preventDefault() {}, stopPropagation() {} });
    }
  };
  const onKeys = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(pickable.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(pickable[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') close(false);
  };

  return (
    <>
      <button
        ref={btn} type="button" id={id} title={title} disabled={disabled} autoFocus={autoFocus}
        aria-haspopup="listbox" aria-expanded={open} aria-label={rest['aria-label']}
        className={`${className} !flex items-center gap-1.5 text-left ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
        style={style}
        onClick={() => (open ? close() : openList())}
        onFocus={onFocus}
        onBlur={(e) => { if (!pop.current?.contains(e.relatedTarget)) onBlur?.(e); }}
        onKeyDown={(e) => {
          if (open) return;
          if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); openList(); }
          else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && showSearch) { e.preventDefault(); openList(); setQuery(e.key); }
        }}
      >
        <span className="flex-1 min-w-0 truncate">{selected?.label ?? ''}</span>
        <ChevronDown size={14} className="shrink-0 opacity-60" />
      </button>
      {/* Keeps the browser's "please fill in" check for required fields. */}
      {required && <input tabIndex={-1} aria-hidden="true" required value={current} onChange={() => {}} name={name}
        style={{ position: 'absolute', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
        onFocus={() => btn.current?.focus()} />}
      {open && pos && createPortal(
        <div ref={pop} role="listbox"
          onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
          className="glass-card rounded-xl border border-bdr shadow-xl overflow-hidden flex flex-col"
          style={{ position: 'fixed', zIndex: 1000, left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxH, background: 'var(--surface-solid, #fff)' }}>
          {showSearch && (
            <div className="flex items-center gap-1.5 px-2.5 py-2 border-b border-bdr">
              <Search size={13} className="text-dim shrink-0" />
              <input ref={searchRef} value={query} onChange={e => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKeys}
                placeholder="Search…" className="flex-1 min-w-0 bg-transparent text-sm text-paper placeholder-dim focus:outline-none" />
            </div>
          )}
          <div ref={listRef} tabIndex={-1} onKeyDown={onKeys} className="overflow-y-auto py-1 focus:outline-none">
            {pickable.length === 0 && <div className="px-3 py-2 text-sm text-dim">No match</div>}
            {shown.map((o, k) => {
              if (o.header) return <div key={`h${k}`} className="px-3 pt-2 pb-1 text-[10px] font-mono font-bold uppercase tracking-[0.14em] text-dim">{o.label}</div>;
              const i = pickable.indexOf(o);
              return (
                <div key={`${o.value}-${k}`} data-i={i} role="option" aria-selected={o.value === current}
                  onMouseEnter={() => i >= 0 && setActive(i)} onClick={() => choose(o)}
                  className={`px-3 py-1.5 text-sm ${o.disabled ? 'text-dim cursor-not-allowed' : 'cursor-pointer text-paper'} ${i === active && !o.disabled ? 'bg-ember/15' : ''} ${o.value === current ? 'font-semibold' : ''} ${o.group ? 'pl-5' : ''}`}>
                  {o.label === '' ? '\u00a0' : o.label}
                </div>
              );
            })}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
