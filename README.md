# Almanac Canvas

Share an Almanac Desk canvas to the web. Anyone with the link can view it and comment with just their name. Each person runs their own copy of this small service on Vercel.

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

## API

| Method | Path | Who |
|---|---|---|
| POST | `/api/canvases` `{title, canvas, commentsEnabled}` | owner |
| PUT | `/api/canvases/:id` | owner |
| DELETE | `/api/canvases/:id` | owner |
| GET | `/api/canvases/:id` | anyone with the link |
| GET, POST | `/api/canvases/:id/comments` | anyone with the link |
| DELETE | `/api/canvases/:id/comments/:commentId` | owner |
| GET | `/api/health` | anyone (says whether your key matches) |

Owner requests send `Authorization: Bearer <SHARE_TOKEN>`. Set `BLOB_ACCESS` to `public` or `private` to skip the store access check.
