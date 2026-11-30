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
  if (!name || !text) return null;
  return { name, text, nodeId };
}
