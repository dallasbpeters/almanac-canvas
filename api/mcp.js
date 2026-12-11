// The Almanac Desk connector: an MCP server (Streamable HTTP, stateless, JSON answers) for Claude
// apps. Add https://<this service>/mcp as a custom connector, or install the almanac-desk plugin.
// Sign-in is OAuth (lib/oauth.js); the data comes from Almanac Desk on the Mac (lib/desk.js).
import { baseUrl, send, readJson } from '../lib/store.js';
import { canUseDesk } from '../lib/oauth.js';
import {
  readSnapshot, enqueue, waitFor, todayIn, age, view, findTask, line, full, searchNotes, cleanNotePath,
} from '../lib/desk.js';
import { findDoc, docTitle, summary, render, plain } from '../lib/boards.js';

export const config = { maxDuration: 60 };

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const DATE = 'YYYY-MM-DD, or today, tomorrow, or a weekday name';

export const TOOLS = [
  {
    name: 'today',
    description: "The user's day in Almanac Desk: the Highlight and three things, tasks due today or overdue, Inbox and Waiting On counts, and the last ritual. Start here for \"what's on my plate\".",
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_tasks',
    description: 'Tasks from My Tasks. view: open (default: sorted, not Inbox or Waiting On), today (due today or overdue), inbox, waiting (what others owe), done (last two weeks), all. query filters by words in the title, notes, or person.',
    inputSchema: { type: 'object', properties: { view: str('Which tasks', { enum: ['open', 'today', 'inbox', 'waiting', 'done', 'all'] }), query: str('Words to match'), limit: { type: 'integer', minimum: 1, maximum: 200 } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'show_task',
    description: 'One task in full: notes, link, who asked, what done looks like. task is its id, an id prefix, or words from the title.',
    inputSchema: { type: 'object', properties: { task: str('Task id or title words') }, required: ['task'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'add_task',
    description: 'Adds a task to My Tasks. With inbox true (or no due date and no other detail) it goes to the Inbox to sort later. waiting_on makes it a Waiting On item: something that person owes the user, with due as the follow-up day.',
    inputSchema: {
      type: 'object',
      properties: {
        title: str('What to do, starting with a verb'), due: str(DATE), notes: str('Details'), inbox: { type: 'boolean' },
        waiting_on: str('Who owes it'), requester: str('Who asked for it'), quadrant: { type: 'integer', minimum: 1, maximum: 4, description: 'Covey quadrant: 1 urgent+important, 2 important, 3 urgent, 4 neither' },
        link: str('A URL it came from'),
      },
      required: ['title'],
    },
  },
  {
    name: 'complete_task',
    description: 'Marks a task done.',
    inputSchema: { type: 'object', properties: { task: str('Task id or title words') }, required: ['task'] },
  },
  {
    name: 'update_task',
    description: 'Changes a task: its due date (none removes it), title, notes (replaces them), or quadrant. Or reopen, or drop it (no longer doing it).',
    inputSchema: {
      type: 'object',
      properties: {
        task: str('Task id or title words'), due: str(`${DATE}, or none`), title: str('New title'), notes: str('New notes'),
        quadrant: { type: 'integer', minimum: 1, maximum: 4 }, status: str('reopen or drop', { enum: ['reopen', 'drop'] }),
      },
      required: ['task'],
    },
  },
  {
    name: 'search_notes',
    description: "Finds notes in the user's Almanac Desk notes (daily notes, meetings, people, projects, docs), boards, and canvases by words in their name or text. Returns paths for read_note (or read_board).",
    inputSchema: { type: 'object', properties: { query: str('Words to find') }, required: ['query'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'read_note',
    description: "Reads one note. path is relative to the notes folder, like 2026-12-10.md, meetings/2026-12-09-1400.md, or people/Tim Smith.md. Leave it out for today's daily note.",
    inputSchema: { type: 'object', properties: { path: str('Note path') } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'append_to_note',
    description: "Adds Markdown to the end of a note, making the note if it is new. Leave out path for today's daily note. Use for things the user wants written down; never rewrites what is there.",
    inputSchema: { type: 'object', properties: { text: str('Markdown to add'), path: str('Note path') }, required: ['text'] },
  },
  {
    name: 'list_boards',
    description: "The user's boards (Kanban: columns of cards, separate from My Tasks) and canvases (cards, groups, and arrows on a whiteboard), with paths for read_board.",
    inputSchema: { type: 'object', properties: { kind: str('Only boards or only canvases', { enum: ['board', 'canvas'] }) } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'read_board',
    description: 'Reads one board or canvas as Markdown: a board by column with its cards (notes, checklists, links), a canvas by group with its cards and arrows. board is its path or name.',
    inputSchema: { type: 'object', properties: { board: str('Board or canvas path or name') }, required: ['board'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'add_card',
    description: 'Adds a card to a board column (by column title or id; the first column if left out). Board cards are not tasks; use add_task for My Tasks.',
    inputSchema: { type: 'object', properties: { board: str('Board path or name'), column: str('Column title or id'), title: str('Card title'), notes: str('Card notes (Markdown)') }, required: ['board', 'title'] },
  },
  {
    name: 'move_card',
    description: 'Moves a board card to another column (by title or id), at the end.',
    inputSchema: { type: 'object', properties: { board: str('Board path or name'), card: str('Card id or title words'), column: str('Column title or id') }, required: ['board', 'card', 'column'] },
  },
  {
    name: 'add_to_canvas',
    description: 'Adds a text card to a canvas, below what is there (inside a group, when group names one).',
    inputSchema: { type: 'object', properties: { canvas: str('Canvas path or name'), text: str('Card text (Markdown)'), group: str('Group label or id') }, required: ['canvas', 'text'] },
  },

];

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const cap = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : undefined);

/** Queues a change for the Mac, waits a little for it, and says what happened. */
async function change(type, args, doing) {
  const a = await enqueue(type, args);
  const done = await waitFor(a.id);
  if (!done) return text(`Queued: ${doing}. Almanac Desk on the Mac hasn't picked it up yet (it may be asleep or closed). It will happen when the app is next online.`);
  if (done.status === 'failed') return text(`Almanac Desk could not ${doing}: ${done.output || 'unknown error'}`, true);
  return text(done.output || `Done: ${doing}.`);
}

export async function callTool(name, args = {}) {
  const snap = await readSnapshot();
  const today = todayIn(snap);
  const tasks = snap?.tasks || [];
  const stale = snap ? '' : 'Almanac Desk has not sent anything yet. Open Almanac Desk on the Mac and turn on Settings > Connections > Claude connector.';
  const asOf = snap ? `\n\n(From Almanac Desk, ${age(snap)}.)` : '';

  switch (name) {
    case 'today': {
      if (!snap) return text(stale, true);
      const f = snap.focus?.day === today ? snap.focus : null;
      const rows = [`Today is ${today}.`];
      if (f?.highlight) rows.push(`Highlight: ${f.highlight.title}${f.highlight.taskID ? ` [${f.highlight.taskID}]` : ''}`);
      for (const t of f?.things || []) rows.push(`Thing: ${t.title}${t.taskID ? ` [${t.taskID}]` : ''}`);
      if (!f) rows.push('No Highlight set for today yet.');
      const due = view(tasks, 'today', today);
      rows.push('', due.length ? `Due today or overdue (${due.length}):` : 'Nothing due today or overdue.', ...due.slice(0, 40).map((t) => line(t, today)));
      const waiting = view(tasks, 'waiting', today);
      const followUp = waiting.filter((t) => t.due && t.due <= today);
      rows.push('', `Inbox: ${view(tasks, 'inbox', today).length}. Waiting On: ${waiting.length}${followUp.length ? ` (${followUp.length} to follow up today)` : ''}. Open: ${view(tasks, 'open', today).length}.`);
      if (snap.review?.ritual) rows.push(`Last ritual: ${snap.review.ritual}${snap.review.completedAt ? ` at ${snap.review.completedAt}` : ''}${snap.review.summary ? ` (${snap.review.summary})` : ''}.`);
      return text(rows.join('\n') + asOf);
    }
    case 'list_tasks': {
      if (!snap) return text(stale, true);
      const name = args.view || 'open';
      const list = view(tasks, name, today, args.query);
      const limit = Math.min(Math.max(Number(args.limit) || 50, 1), 200);
      if (!list.length) return text(`No ${name} tasks${args.query ? ` matching "${args.query}"` : ''}.${asOf}`);
      return text(`${list.length} ${name} task${list.length === 1 ? '' : 's'}${list.length > limit ? `, first ${limit}` : ''}:\n${list.slice(0, limit).map((t) => line(t, today)).join('\n')}${asOf}`);
    }
    case 'show_task': {
      if (!snap) return text(stale, true);
      const t = findTask(tasks, args.task);
      return t ? text(full(t) + asOf) : text(`No task matches "${args.task}". Try list_tasks with a query.`, true);
    }
    case 'add_task': {
      const title = cap(args.title, 300);
      if (!title) return text('A task needs a title.', true);
      const clean = { title, due: cap(args.due, 20), notes: cap(args.notes, 5000), inbox: args.inbox === true, waitingOn: cap(args.waiting_on, 80), requester: cap(args.requester, 80), quadrant: [1, 2, 3, 4].includes(args.quadrant) ? args.quadrant : undefined, ref: cap(args.link, 1000) };
      return change('add', clean, `add "${title}"`);
    }
    case 'complete_task': {
      const t = snap ? findTask(tasks, args.task) : null;
      const ref = t?.id || cap(args.task, 300);
      if (!ref) return text('Which task?', true);
      return change('done', { task: ref }, `mark "${t?.title || ref}" done`);
    }
    case 'update_task': {
      const t = snap ? findTask(tasks, args.task) : null;
      const ref = t?.id || cap(args.task, 300);
      if (!ref) return text('Which task?', true);
      const clean = { task: ref, due: cap(args.due, 20), title: cap(args.title, 300), notes: cap(args.notes, 5000), quadrant: [1, 2, 3, 4].includes(args.quadrant) ? args.quadrant : undefined, status: ['reopen', 'drop'].includes(args.status) ? args.status : undefined };
      if (Object.values(clean).filter((v) => v !== undefined).length < 2) return text('Nothing to change. Give due, title, notes, quadrant, or status.', true);
      return change('update', clean, `update "${t?.title || ref}"`);
    }
    case 'search_notes': {
      if (!snap) return text(stale, true);
      const words = String(args.query || '').toLowerCase().split(/\s+/).filter(Boolean);
      const docHits = (snap.docs || []).filter((d) => { const hay = `${d.path}\n${plain(d)}`.toLowerCase(); return words.length && words.every((w) => hay.includes(w)); })
        .map((d) => ({ path: d.path, title: `${docTitle(d)} (${d.kind}; open with read_board)`, modified: d.modified }));
      const hits = [...searchNotes(snap, args.query), ...docHits].slice(0, 20);
      if (!hits.length) return text(`No notes match "${args.query}".${asOf}`);
      return text(hits.map((h) => `- ${h.path}${h.title && h.title !== h.path ? ` — ${h.title}` : ''} (${(h.modified || '').slice(0, 10)})${h.snippet ? `\n  …${h.snippet}…` : ''}`).join('\n') + asOf);
    }
    case 'read_note': {
      const path = args.path ? cleanNotePath(args.path) : `${today}.md`;
      if (!path) return text('That is not a note path. Use one from search_notes.', true);
      const cached = snap?.notes?.find((n) => n.path === path);
      if (cached && !cached.truncated) return text(`# ${path}\n\n${cached.text}${asOf}`);
      return change('read_note', { path }, `read ${path}`);
    }
    case 'append_to_note': {
      const body = typeof args.text === 'string' ? args.text.trim().slice(0, 20000) : '';
      if (!body) return text('Nothing to add.', true);
      const path = args.path ? cleanNotePath(args.path) : `${today}.md`;
      if (!path) return text('That is not a note path.', true);
      return change('append_note', { path, text: body }, `add to ${path}`);
    }
    case 'list_boards': {
      if (!snap) return text(stale, true);
      const docs = (snap.docs || []).filter((d) => !args.kind || d.kind === args.kind);
      if (!docs.length) return text(`No ${args.kind ? `${args.kind}s` : 'boards or canvases'} yet.${asOf}`);
      return text(docs.map((d) => `- ${docTitle(d)} (${d.kind}, ${summary(d)}, changed ${(d.modified || '').slice(0, 10)}): ${d.path}`).join('\n') + asOf);
    }
    case 'read_board': {
      if (!snap) return text(stale, true);
      const doc = findDoc(snap.docs, args.board);
      return doc ? text(render(doc) + asOf) : text(`No board or canvas matches "${args.board}". Try list_boards.`, true);
    }
    case 'add_card':
    case 'move_card': {
      const doc = snap ? findDoc(snap.docs, args.board, 'board') : null;
      if (!doc) return text(`No board matches "${args.board}". Try list_boards.`, true);
      if (/(^|\/)Agent review\.board$/.test(doc.path)) return text('The Agent review board is made by almanac-agent. Use the Agents tab instead.', true);
      if (name === 'add_card') {
        const title = cap(args.title, 300);
        if (!title) return text('A card needs a title.', true);
        return change('add_card', { path: doc.path, column: cap(args.column, 120), title, notes: cap(args.notes, 10000) }, `add "${title}" to ${docTitle(doc)}`);
      }
      return change('move_card', { path: doc.path, card: cap(args.card, 300), column: cap(args.column, 120) }, `move "${args.card}" on ${docTitle(doc)}`);
    }
    case 'add_to_canvas': {
      const doc = snap ? findDoc(snap.docs, args.canvas, 'canvas') : null;
      if (!doc) return text(`No canvas matches "${args.canvas}". Try list_boards.`, true);
      const body = typeof args.text === 'string' ? args.text.trim().slice(0, 10000) : '';
      if (!body) return text('Nothing to add.', true);
      return change('add_to_canvas', { path: doc.path, text: body, group: cap(args.group, 120) }, `add a card to ${docTitle(doc)}`);
    }
    default:
      return null;
  }
}

function reply(id, result) { return { jsonrpc: '2.0', id, result }; }
function fail(id, code, message) { return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }; }

async function answer(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(msg?.id, -32600, 'Invalid request');
  const isNote = msg.id === undefined;
  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return reply(msg.id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'almanac-desk', title: 'Almanac Desk', version: '1.0.0' },
        instructions: "The user's Almanac Desk: My Tasks (their commitments, with a daily Highlight and three things) their notes (daily notes, meetings, people, projects), and their boards and canvases. Start with today. Changes are done by Almanac Desk on their Mac, usually within seconds. Task ids are 8 characters; show titles to the user, not ids.",
      });
    }
    case 'ping': return reply(msg.id, {});
    case 'tools/list': return reply(msg.id, { tools: TOOLS });
    case 'tools/call': {
      try {
        const out = await callTool(msg.params?.name, msg.params?.arguments || {});
        return out ? reply(msg.id, out) : fail(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
      } catch (e) {
        console.error(e);
        return reply(msg.id, text(`Almanac Desk connector error: ${e.message}`, true));
      }
    }
    case 'resources/list': return reply(msg.id, { resources: [] });
    case 'prompts/list': return reply(msg.id, { prompts: [] });
    default:
      return isNote ? null : fail(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Mcp-Session-Id, mcp-protocol-version');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  if (req.method === 'OPTIONS') return send(res, 204);
  if (!canUseDesk(req)) {
    res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${baseUrl(req)}/.well-known/oauth-protected-resource"`);
    return send(res, 401, { error: 'unauthorized', error_description: 'Sign in to Almanac Desk' });
  }
  if (req.method === 'GET') return send(res, 405, { error: 'This server answers POST only (no event stream).' });
  if (req.method === 'DELETE') return send(res, 204);
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, fail(null, -32700, 'Parse error')); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(answer))).filter(Boolean);
    return out.length ? send(res, 200, out) : send(res, 202);
  }
  const out = await answer(body);
  return out ? send(res, 200, out) : send(res, 202);
}
