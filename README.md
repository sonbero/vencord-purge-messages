# PurgeMessages

A Vencord userplugin for bulk deleting messages in any DM or channel — an Undiscord-style purge built into the client.

Deletes **newest messages first**, runs in the background with a floating progress bubble, and never touches your auth token (it uses Discord's own `RestAPI`).

![UI](https://user-images.githubusercontent.com/3372598/222977831-88eeb59a-186a-4947-8e33-0ac245c3af5c.gif)

## Features

- **Trash icon in the chat box** — open any DM or channel and click the 🗑 button in the chat toolbar
- **Right-click menu entries** — channel context menu, group DM menu, and the DM-list user menu
- **Simple one-window UI**:
  - Whose messages: only mine (default) or everyone's (needs Manage Messages)
  - Containing text filter
  - After / Before bounds — accept dates (`2024-06-01`) or message IDs
  - Message limit and a speed slider
  - Include pinned messages toggle
  - Live log of every deletion
- **Runs in the background** — close the window any time; a progress bubble stays in the corner with a Stop button
- **Newest-first deletion** — walks the channel from the most recent message backwards with cursor pagination, so it never stops halfway like offset-based search purges do
- **Rate-limit aware** — respects `retry_after` on both fetch and delete, backs off and retries

## Installing

This is a **userplugin**, not a public Vencord plugin — Vencord's plugin rules ban bulk-delete/selfbot-style plugins, so it cannot be merged upstream and is not in the plugin browser.

1. Have a [Vencord development setup](https://docs.vencord.dev/installing/) working (`pnpm i`, `pnpm build --dev`).
2. Copy `src/` into `src/userplugins/purgeMessages/` in your Vencord checkout:

```
src/userplugins/purgeMessages/
├── index.tsx           plugin definition, chat-bar button, context menus
├── UndiscordWindow.tsx modal UI + floating progress bubble
├── runner.ts           background runner ( survives window close)
├── purger.ts           fetch + delete engine
└── styles.css
```

3. `pnpm build --dev`, restart Discord, enable **PurgeMessages** in Vencord settings.

## Warnings

- **Bulk deleting via user automation is against Discord's Terms of Service.** Account risk is real; use at your own risk.
- Deletion is **permanent**. There is no undo.
- Deleting messages that are not yours requires the **Manage Messages** permission.

## License

MIT — original Undiscord by [victornpb](https://github.com/victornpb/undiscord); this Vencord rewrite by [sonbero](https://github.com/sonbero).
