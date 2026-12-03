// Moving cards on a shared board. Anyone with the link can move a card to another column or place;
// each move is also kept in a short log, so Almanac Desk can replay the moves onto its own copy.

export const MAX_MOVES = 500;

const idOk = (v) => typeof v === 'string' && v.length > 0 && v.length <= 100;

export function cleanMove(body) {
  if (!body || !idOk(body.cardId) || !idOk(body.toColumn)) return null;
  const before = body.before == null ? null : body.before;
  if (before !== null && !idOk(before)) return null;
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
  return { cardId: body.cardId, toColumn: body.toColumn, before, name: name || undefined };
}

/** Moves the card into `toColumn`, in front of `before` (or last). Returns false if nothing matches. */
export function moveCard(board, { cardId, toColumn, before }) {
  const target = board.columns.find((c) => c.id === toColumn);
  if (!target) return false;
  if (before === cardId) return board.columns.some((c) => c.cards.some((k) => k.id === cardId));
  let card = null;
  for (const c of board.columns) {
    const i = c.cards.findIndex((k) => k.id === cardId);
    if (i >= 0) { [card] = c.cards.splice(i, 1); break; }
  }
  if (!card) return false;
  const at = before ? target.cards.findIndex((k) => k.id === before) : -1;
  if (at >= 0) target.cards.splice(at, 0, card); else target.cards.push(card);
  return true;
}

/** Adds the move to the record's log with the next number, keeping the newest MAX_MOVES. */
export function logMove(rec, move, at) {
  const seq = (rec.moveSeq || 0) + 1;
  rec.moveSeq = seq;
  rec.moves = [...(rec.moves || []), { seq, ...move, at }].slice(-MAX_MOVES);
  return seq;
}
