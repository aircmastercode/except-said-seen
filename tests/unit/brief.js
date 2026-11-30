// A one-line, human-checkable form of a parsed expectation, used by the parser's test table.
//
//   text eq 2 @cart count
//   state disabled @place order button
//   exists present [error] "email is required"
//   count eq 3 @items in cart

export function brief(e) {
  if (e.kind === 'note') return 'note';
  const t = e.target;
  const parts = [e.kind, e.op];
  if (e.value !== undefined) parts.push(typeof e.value === 'string' ? `"${e.value}"` : String(e.value));
  if (e.value2 !== undefined) parts.push(`..${e.value2}`);
  if (e.unit) parts.push(e.unit);
  if (e.negated) parts.push('not');
  if (e.method) parts.push(e.method);
  if (e.by !== undefined) parts.push(`by ${e.by}`);
  if (t) {
    if (t.kindOf) parts.push(`[${t.kindOf}]`);
    const name = t.kindOf ? (t.kindRest || '') : (t.head || t.phrase || '');
    const who = t.deictic && !(t.tokens && t.tokens.length) ? `<${t.deictic}>` : `${t.deictic ? `<${t.deictic}> ` : ''}${name}`;
    if (who.trim()) parts.push(`@${who.trim()}`);
    if (t.scope) parts.push(`in ${t.scope}`);
    if (t.ordinal) parts.push(`#${t.ordinal}`);
    if (t.quant) parts.push('(all)');
  }
  if (e.text) parts.push(`"${e.text}"`);
  if (e.cond) parts.push(`when:${e.cond.tense}:${e.cond.verb} ${e.cond.phrase}`.trim());
  return parts.join(' ');
}
