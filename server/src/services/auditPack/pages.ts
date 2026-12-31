/** The pages of the pack. Plain HTML that needs nothing from outside and runs nothing. */
export class Html { constructor(readonly text: string) {} }
export type Piece = Html | string | number | null | undefined | false | Piece[];

const ESCAPED: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const put = (p: Piece): string => (p instanceof Html ? p.text : Array.isArray(p) ? p.map(put).join('') : p === null || p === undefined || p === false ? '' : String(p).replace(/[&<>"']/g, (c) => ESCAPED[c]));
/** Whatever is put in is text, unless it was made here. */
export const html = (parts: TemplateStringsArray, ...values: Piece[]): Html => new Html(parts.reduce((all, part, i) => all + put(values[i - 1]) + part));

const STYLE = new Html(`body{font:14px/1.5 system-ui,sans-serif;color:#1b2333;max-width:1000px;margin:32px auto;padding:0 20px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:32px 0 8px}p{margin:4px 0}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:6px 14px 6px 0;border-top:1px solid #dfe3ea}td{overflow-wrap:anywhere}td p{margin:0 0 4px}th{font-weight:600}time{white-space:nowrap}
.note{color:#5a6478}.problem{border-left:3px solid #b3261e;padding-left:12px}a{color:#1b2333}@media print{body{margin:0}}`);

export const page = (title: string, body: Piece): string => html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${title}</title><style>${STYLE}</style></head>
<body>
${body}
</body></html>
`.text;

export const table = (head: string[], rows: Piece[][]): Html => html`<table><thead><tr>${head.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>
${rows.map((row) => html`<tr>${row.map((c) => html`<td>${c}</td>`)}</tr>
`)}</tbody></table>`;

export const problems = (list: string[]): Piece => list.length > 0 && html`<div class="problem">${list.map((p) => html`<p>${p}</p>`)}</div>`;
export const link = (to: string, text: string): Html => html`<a href="${to}">${text}</a>`;
/** One clock for everybody who reads it. */
export const clock = (at: Date): string => `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
export const time = (at: Date | null | undefined): Piece => at && html`<time>${clock(at)}</time>`;
