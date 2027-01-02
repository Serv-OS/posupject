// One payslip as a PDF. It shows what the law asks for: pay before and after,
// what is taken off and why, and the hours when pay depends on them.
import { fmtMoney } from './money.js';

export const gbp = (n) => (Number(n) < 0 ? `-${fmtMoney(-n, 'GBP')}` : fmtMoney(n, 'GBP'));
const long = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** What is taken off, in the order it is shown. */
export const takenOff = (s) => [['Income tax', s.tax], ['National Insurance', s.employeeNi], ['Student loan', s.loan], ['Postgraduate loan', s.pgLoan], ['Pension', s.pensionEmployee + (s.pensionBack?.employee || 0)], ['Pension paid back to you', -(s.pensionBack?.employee || 0)]].filter(x => Number(x[1]));
/** What we put in, before anything that came back out. */
export const weAdd = (s) => Number(s.pensionEmployer || 0) + Number(s.pensionBack?.employer || 0);

export async function buildPayslipPdf(s) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ unit: 'pt', format: 'a4' }), W = doc.internal.pageSize.getWidth(), p = s.print || {};
  const text = (t, x, y, size, bold, grey, align) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); doc.setTextColor(...(grey ? [110, 110, 110] : [25, 25, 25])); doc.text(String(t), x, y, { align: align || 'left' }); };
  text(p.employer, 40, 56, 15, true); text('Payslip', W - 40, 56, 15, true, false, 'right');
  text(p.month, W - 40, 73, 10, false, true, 'right');
  if (p.payeRef) text(`PAYE reference ${p.payeRef}`, 40, 73, 10, false, true);
  text(p.name, 40, 112, 13, true);
  const left = [`Paid on ${long(p.payday)}`, `For ${long(p.start)} to ${long(p.end)}`], right = [`Tax code ${s.taxCode}`, `National Insurance ${[p.ni, `letter ${s.niLetter}`].filter(Boolean).join(', ')}`];
  left.forEach((t, i) => text(t, 40, 130 + i * 15, 10, false, true)); right.forEach((t, i) => text(t, W - 40, 130 + i * 15, 10, false, true, 'right'));
  const table = (head, body, startY, foot) => { autoTable(doc, { head: [head], body, foot: foot ? [foot] : undefined, startY, margin: { left: 40, right: 40 }, theme: 'plain', styles: { fontSize: 10.5, cellPadding: { top: 6, bottom: 6, left: 0, right: 0 }, textColor: [25, 25, 25] },
    headStyles: { fontStyle: 'bold', textColor: [110, 110, 110], fontSize: 9.5 }, footStyles: { fontStyle: 'bold' }, columnStyles: { [head.length - 1]: { halign: 'right' } },
    didParseCell: (c) => { if (c.column.index === head.length - 1) c.cell.styles.halign = 'right'; },
    didDrawCell: (c) => { doc.setDrawColor(225); doc.setLineWidth(.6); doc.line(c.cell.x, c.cell.y + c.cell.height, c.cell.x + c.cell.width, c.cell.y + c.cell.height); } }); return doc.lastAutoTable.finalY + 20; };
  let y = table(['Pay', '', 'Amount'], s.lines.map(l => [l.label, l.note || '', gbp(l.amount)]), 172, ['Pay before tax', '', gbp(s.gross)]);
  const off = takenOff(s); y = table(['Taken off', 'Amount'], off.length ? off.map(([l, a]) => [l, gbp(a)]) : [['Nothing this month', gbp(0)]], y);
  const more = [...s.after.map(x => [x.note ? `${x.label}, ${x.note}` : x.label, gbp(x.amount)]), ...(s.expenses ? [['Expenses paid back, no tax', gbp(s.expenses)]] : [])];
  if (more.length) y = table(['After tax', 'Amount'], more, y);
  doc.setFillColor(238, 250, 242); doc.roundedRect(40, y - 4, W - 80, 46, 8, 8, 'F'); text('Paid to you', 56, y + 24, 13, true); text(gbp(s.toPay), W - 56, y + 25, 17, true, false, 'right');
  y += 66; text('This tax year so far with us', 40, y, 9.5, true, true);
  const t = s.ytd || {}; [['Pay', t.pay], ['Tax', t.tax], ['National Insurance', t.ni], ['Pension', t.pension]].forEach(([l, v], i) => { text(l, 40 + i * 130, y + 18, 9.5, false, true); text(gbp(v || 0), 40 + i * 130, y + 33, 11, true); });
  if (weAdd(s)) text(`We paid ${gbp(weAdd(s))} into your pension, and the government adds ${gbp(s.pensionRelief)} in tax relief.`, 40, y + 58, 9.5, false, true);
  if (s.message) { doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(25, 25, 25); doc.text(doc.splitTextToSize(s.message, W - 80), 40, y + 84); }
  return doc;
}
export async function downloadPayslip(s) { (await buildPayslipPdf(s)).save(`Payslip ${s.print?.month || ''}${s.print?.name ? ` ${s.print.name}` : ''}.pdf`); }
