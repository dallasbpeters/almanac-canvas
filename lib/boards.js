// Boards (.board: columns of cards) and canvases (.canvas: cards and arrows) from the Mac's
// snapshot (`docs`), written out as Markdown for Claude.

const short = (s, n = 60) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
export const docTitle = (doc) => doc.path.split('/').pop().replace(/\.(board|canvas)$/, '');

export function findDoc(docs, ref, kind) {
  const r = String(ref || '').trim().toLowerCase().replace(/^memory\//, '');
  if (!r) return null;
  const pool = (docs || []).filter((d) => !kind || d.kind === kind);
  return pool.find((d) => d.path.toLowerCase() === r)
    || pool.find((d) => docTitle(d).toLowerCase() === r)
    || pool.find((d) => d.path.toLowerCase().includes(r))
    || null;
}

export function summary(doc) {
  if (doc.kind === 'board') {
    const cols = doc.data?.columns || [];
    return `${cols.length} columns, ${cols.reduce((n, c) => n + (c.cards?.length || 0), 0)} cards`;
  }
  const nodes = doc.data?.nodes || [];
  return `${nodes.filter((n) => n.type !== 'group').length} cards, ${(doc.data?.edges || []).length} arrows`;
}

function cardLines(card) {
  const out = [`- ${card.title || '(untitled)'} [${card.id}]`];
  if (card.notes) out.push(...String(card.notes).trim().split('\n').map((l) => `  ${l}`));
  for (const c of card.checklist || []) out.push(`  - [${c.done ? 'x' : ' '}] ${c.text}`);
  for (const l of card.links || []) out.push(`  - ${l.title ? `${l.title}: ` : ''}${l.url}`);
  return out;
}

function nodeText(n) {
  switch (n.type) {
    case 'file': return `Note or image: ${n.file}`;
    case 'link': return `Link: ${n.url}`;
    case 'group': return `Group: ${n.label || ''}`;
    default: return String(n.text || '').trim();
  }
}

/** A board or canvas as Markdown. */
export function render(doc) {
  const rows = [`# ${docTitle(doc)} (${doc.kind}, ${doc.path})`];
  if (doc.kind === 'board') {
    for (const col of doc.data?.columns || []) {
      rows.push('', `## ${col.title || '(untitled column)'} [${col.id}] (${col.cards?.length || 0})`);
      for (const card of col.cards || []) rows.push(...cardLines(card));
    }
    return rows.join('\n');
  }
  const nodes = doc.data?.nodes || [];
  const groups = nodes.filter((n) => n.type === 'group').sort((a, b) => a.y - b.y || a.x - b.x);
  const inside = (n, g) => {
    const cx = n.x + (n.width || 0) / 2, cy = n.y + (n.height || 0) / 2;
    return cx >= g.x && cx <= g.x + (g.width || 0) && cy >= g.y && cy <= g.y + (g.height || 0);
  };
  const placed = new Set();
  const block = (n) => {
    const t = nodeText(n);
    const [first, ...rest] = t.split('\n');
    return [`- ${first || '(empty)'} [${n.id}]`, ...rest.map((l) => `  ${l}`)];
  };
  const byPos = (a, b) => a.y - b.y || a.x - b.x;
  // Smallest group first, so a card in a nested group lands in the inner one.
  const fit = [...groups].sort((a, b) => (a.width * a.height) - (b.width * b.height));
  const home = new Map();
  for (const n of nodes) {
    if (n.type === 'group') continue;
    const g = fit.find((g) => inside(n, g));
    if (g) { home.set(n.id, g.id); placed.add(n.id); }
  }
  for (const g of groups) {
    const members = nodes.filter((n) => home.get(n.id) === g.id).sort(byPos);
    rows.push('', `## ${g.label || 'Group'} [${g.id}]`);
    for (const n of members) rows.push(...block(n));
  }
  const loose = nodes.filter((n) => n.type !== 'group' && !placed.has(n.id)).sort(byPos);
  if (loose.length) {
    rows.push('', groups.length ? '## Not in a group' : '## Cards');
    for (const n of loose) rows.push(...block(n));
  }
  const edges = doc.data?.edges || [];
  if (edges.length) {
    const label = new Map(nodes.map((n) => [n.id, short(nodeText(n).split('\n')[0], 50)]));
    rows.push('', '## Arrows');
    for (const e of edges) rows.push(`- ${label.get(e.fromNode) || e.fromNode} → ${label.get(e.toNode) || e.toNode}${e.label ? ` (${e.label})` : ''}`);
  }
  return rows.join('\n');
}

/** Plain text of a doc, for search. */
export function plain(doc) {
  if (doc.kind === 'board') {
    return (doc.data?.columns || []).flatMap((c) => [c.title, ...(c.cards || []).flatMap((k) => [k.title, k.notes, ...(k.checklist || []).map((x) => x.text)])]).filter(Boolean).join('\n');
  }
  return (doc.data?.nodes || []).map(nodeText).join('\n');
}
