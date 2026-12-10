export function cleanTitle(t) {
  return (typeof t === 'string' && t.trim() ? t.trim() : 'Untitled canvas').slice(0, 200);
}

export function cleanCanvas(c) {
  if (!c || !Array.isArray(c.nodes) || !Array.isArray(c.edges)) return null;
  if (c.nodes.length > 2000 || c.edges.length > 4000) return null;
  return { nodes: c.nodes, edges: c.edges };
}

export function cleanComment(body) {
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 4000) : '';
  const nodeId = typeof body.nodeId === 'string' && body.nodeId.length <= 100 ? body.nodeId : null;
  // A reply names the comment it answers.
  const parentId = typeof body.parentId === 'string' && /^[A-Za-z0-9_-]{6,32}$/.test(body.parentId) ? body.parentId : null;
  if (!name || !text) return null;
  return parentId ? { name, text, nodeId, parentId } : { name, text, nodeId };
}

// The Slack message a comment is, set by Almanac Desk (owner only).
export function cleanSlackFields(body) {
  const out = {};
  if (typeof body.slackTs === 'string' && /^\d+\.\d+$/.test(body.slackTs)) out.slackTs = body.slackTs;
  if (typeof body.slackChannel === 'string' && /^[CG][A-Z0-9]{6,}$/.test(body.slackChannel)) out.slackChannel = body.slackChannel;
  if (typeof body.slackUserId === 'string' && /^[UW][A-Z0-9]{6,}$/.test(body.slackUserId)) out.slackUserId = body.slackUserId;
  if (typeof body.image === 'string' && /^https:\/\//.test(body.image) && body.image.length < 500) out.image = body.image;
  return out;
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const color = (v) => (typeof v === 'string' && /^([1-6]|#[0-9a-fA-F]{6})$/.test(v) ? v : undefined);

// A Kanban board from Almanac Desk: columns of cards, each with an id comments can point at.
export function cleanBoard(b) {
  if (!b || !Array.isArray(b.columns) || b.columns.length > 50) return null;
  let total = 0;
  const columns = [];
  for (const c of b.columns) {
    if (!c || typeof c.id !== 'string' || !Array.isArray(c.cards)) return null;
    total += c.cards.length;
    if (total > 2000) return null;
    const cards = [];
    for (const k of c.cards) {
      if (!k || typeof k.id !== 'string') return null;
      const checklist = Array.isArray(k.checklist)
        ? k.checklist.slice(0, 200).filter((i) => i && typeof i.id === 'string')
            .map((i) => ({ id: i.id.slice(0, 100), text: str(i.text, 500), done: i.done === true }))
        : undefined;
      const links = Array.isArray(k.links)
        ? k.links.slice(0, 50).filter((l) => l && typeof l.id === 'string' && typeof l.url === 'string' && /^https?:\/\//i.test(l.url) && l.url.length <= 2000)
            .map((l) => ({ id: l.id.slice(0, 100), url: l.url, title: str(l.title, 200) || undefined }))
        : undefined;
      cards.push(JSON.parse(JSON.stringify({ id: k.id.slice(0, 100), title: str(k.title, 500), notes: str(k.notes, 20000) || undefined, color: color(k.color), checklist, links, almanacAuthor: str(k.almanacAuthor, 80) || undefined })));
    }
    columns.push(JSON.parse(JSON.stringify({ id: c.id.slice(0, 100), title: str(c.title, 200), color: color(c.color), cards })));
  }
  return { columns };
}
