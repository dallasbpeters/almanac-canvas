# Almanac Canvas

Share an Almanac Desk canvas or board to the web. Anyone with the link can view it, comment with just their name, and (unless you turn it off) edit it: add, edit, move, resize, connect, and delete cards on a canvas, or add, edit, and move cards on a board. Edits show up live for everyone with the page open, and come back into Almanac Desk. Each person runs their own copy of this small service on Vercel.

## Set up (about 5 minutes)

1. In Almanac Desk, open **Settings > Connections > Canvas sharing**.
2. Click **Generate key**. The key is saved in your Keychain and copied.
3. Click **Deploy to Vercel**, or use this button:

   [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fdallasbpeters%2Falmanac-canvas&project-name=almanac-canvas&repository-name=almanac-canvas&env=SHARE_TOKEN&envDescription=The%20key%20from%20Almanac%20Desk%20%3E%20Settings%20%3E%20Connections%20%3E%20Canvas%20sharing&stores=%5B%7B%22type%22%3A%22blob%22%7D%5D)

   Sign in or sign up, paste the key when Vercel asks for **SHARE_TOKEN**, and let it add a Blob store.
4. Copy your project's address (for example `https://almanac-canvas-yourname.vercel.app`) into **Service address** in Settings.
5. Click **Test connection**. When it says "Connected", share a canvas from its toolbar.

## What it stores

Canvases and comments live in your project's Vercel Blob store. Links use a random code; pages ask search engines not to list them. Only someone with your key can share, update, or delete. Stop sharing a canvas from the app to delete its copy and comments.

## Live editing

Every edit is an operation with a number, kept in a change log next to the shared copy (`ops/<id>.json` in Blob, the newest 300 or about 1.5 MB). Open pages ask for the operations after the last one they have every 2 seconds while the tab shows (5 seconds after five quiet minutes, 30 seconds when hidden), so others see an edit within a couple of seconds. Later edits win, field by field. A card someone is typing in is left alone until they finish.

Almanac Desk reads the same log and applies it to your `.canvas` or `.board` file, keeping card ids. When you (or Claude) change the file, the app sends the new version; the service turns the difference into operations, so open pages update without reloading. The app's update names the last operation it has taken in, and is refused until it has taken in any newer web edits, so a web edit is never overwritten. If the log no longer reaches back far enough, the app and the page take the shared copy as it is.

Each poll reads the change log from Blob once, so a page left open counts toward your Blob operations (about 1,800 an hour while visible and active).

**Anyone with the link can edit** is on for new shares and can be turned off from the app's Share menu. Cards added on the web carry the name the person gave (`almanacAuthor`). Cards made from notes and images can be moved and resized on the web, but their text stays as it is in your notes.

## Slack (optional)

Hook a shared canvas to a Slack channel. Each new comment thread posts there, in the commenter's name. Replies in the Slack thread come back to the canvas, and replies on the canvas go into the Slack thread and ping the person who started it. People can **Sign in with Slack** on the page, so their comments carry their Slack name and picture. Guests can still comment with just a name.

1. Go to https://api.slack.com/apps > **Create New App** > **From a manifest**, pick your workspace, and paste `slack-app-manifest.json` (change `dallas-canvas.vercel.app` to your address). Install it.
2. In Vercel > your project > Settings > Environment Variables, add:
   - `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET` (Basic Information > App Credentials)
   - `SLACK_SIGNING_SECRET` (same page)
   - `SLACK_BOT_TOKEN` (OAuth & Permissions > Bot User OAuth Token, `xoxb-...`)
   - `SLACK_TEAM_ID` (optional: only your workspace can sign in)
3. Redeploy. Slack checks the Events URL once the service has the signing secret (Event Subscriptions > Retry).
4. In Almanac Desk, open a shared canvas's Share menu > **Slack Channel…** and type the channel name. For a private channel, `/invite @Almanac Canvas` there first.

## API

| Method | Path | Who |
|---|---|---|
| POST | `/api/canvases` `{title, canvas, commentsEnabled}` | owner |
| PUT | `/api/canvases/:id` `{canvas or board, title, commentsEnabled, editsEnabled, slackChannel, baseSeq}` | owner |
| DELETE | `/api/canvases/:id` | owner |
| GET | `/api/canvases/:id` | anyone with the link |
| GET, POST | `/api/canvases/:id/comments` | anyone with the link |
| GET | `/api/canvases/:id/ops?after=<n>` | anyone with the link: `{opSeq, ops, gap}` |
| POST | `/api/canvases/:id/ops` `{op, opId, client, name, after}` | anyone with the link, while editing is on |
| GET, POST | `/api/canvases/:id/moves` | the older board move log, still kept for older apps |
| DELETE | `/api/canvases/:id/comments/:commentId` | owner |
| GET | `/api/health` | anyone (says whether your key matches) |
| GET | `/api/slack/login?return=/c/:id`, `/api/slack/callback`, `/api/slack/me`; POST `/api/slack/logout` | Sign in with Slack |
| POST | `/api/slack/events` | Slack (signed) |

Run `npm test` to check the change log against an in-memory store.

Owner requests send `Authorization: Bearer <SHARE_TOKEN>`. Set `BLOB_ACCESS` to `public` or `private` to skip the store access check.
