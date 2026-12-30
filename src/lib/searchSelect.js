// Pure parts of SearchSelect: read <option>/<optgroup> children into a flat
// list, and filter it by what was typed. React helpers are passed in so this
// file has no imports and is tested on plain objects.

const textOf = (node) => {
  if (node == null || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node.props) return textOf(node.props.children);
  return '';
};

/** [{ value, label, disabled, group } | { header: true, label }] in order. */
export function optionsFrom(children, R) {
  const out = [];
  const walk = (kids, group) => {
    R.Children.forEach(kids, (c) => {
      if (!R.isValidElement(c)) return;
      if (c.type === R.Fragment) { walk(c.props.children, group); return; }
      if (c.type === 'optgroup') {
        out.push({ header: true, label: String(c.props.label ?? '') });
        walk(c.props.children, String(c.props.label ?? ''));
        return;
      }
      if (c.type === 'option') {
        if (c.props.hidden) return;
        const label = textOf(c.props.children);
        const value = c.props.value === undefined ? label : String(c.props.value ?? '');
        out.push({ value, label, disabled: !!c.props.disabled, group: group || null });
      }
    });
  };
  walk(children, null);
  return out;
}

/** Every typed word must appear in the option (or its group). Group headers
 *  stay only when something under them matches. */
export function filterOptions(options, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return options;
  const hit = (o) => {
    const hay = `${o.label} ${o.group || ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const out = [];
  let header = null;
  for (const o of options) {
    if (o.header) { header = o; continue; }
    if (!hit(o)) continue;
    if (header && o.group === header.label && !out.includes(header)) out.push(header);
    out.push(o);
  }
  return out;
}
