# JaniTavern Extra

SillyTavern extension for [JaniTavern](https://github.com/MTOriginal/JaniTavern), the desktop bridge that connects SillyTavern to JanitorAI. It adds two prompt helpers to the chat bar and keeps JanitorAI's temperature and max response tokens in sync with SillyTavern.

## Install

1. Install and start [JaniTavern](https://github.com/MTOriginal/JaniTavern), then sign in to JanitorAI in its window and open a character chat.
2. In SillyTavern, open **Extensions -> Install extension** and paste:

   `https://github.com/MTOriginal/JaniTavern-Extra`

   Or clone this repository into your SillyTavern extensions folder:

   ```sh
   git clone https://github.com/MTOriginal/JaniTavern-Extra.git "data/default-user/extensions/JaniTavern-Extra"
   ```

3. Reload SillyTavern. The extension panel appears under **Extensions -> JaniTavern Extra**.
4. Point SillyTavern at JaniTavern: **Chat Completion -> Custom (OpenAI-compatible)**, Base URL `http://127.0.0.1:7777/v1` (or the LAN URL shown in JaniTavern), model `janitorai`.
5. If JaniTavern has an API key set, enter the same key under **Extensions -> JaniTavern Extra -> JaniTavern API key**.

## Prompt helpers

Two buttons appear next to the SillyTavern message box:

- **Enhance my draft** sends the message box text to the **Enhance my draft** action in the open JanitorAI character chat, clicks **Keep** when JanitorAI finishes, and puts the kept text back in the SillyTavern message box for review.
- **Write something for me** does the same with JanitorAI's **Write something for me** action, using the message box text as the note.

Each button can be hidden under **Extensions -> JaniTavern Extra**. The helpers do not call SillyTavern's prompt generator and do not add messages to the SillyTavern chat. SillyTavern sends the message box text to JaniTavern's `POST /jani/helper` endpoint, and JaniTavern drives the real JanitorAI page:

1. It writes the draft into the open JanitorAI composer.
2. It opens JanitorAI's **Commands** menu and clicks the matching action.
3. It waits for the result, clicks **Keep**, and reads the kept text.
4. The kept text replaces the SillyTavern message box text only if the message box did not change while the helper was running.

If the helper times out or fails, JaniTavern restores the original JanitorAI composer text. The JanitorAI window must stay open on a signed-in character chat while a helper runs.

## Generation controls

**Temperature** and **Max response tokens** under **Extensions -> JaniTavern Extra** write to SillyTavern's chat completion settings and push the values live to JaniTavern through its `POST /jani/generation-settings` endpoint. JaniTavern applies them to the signed-in JanitorAI account through the open page when available, with a `PATCH /hampter/api-settings` fallback, reads back the effective values, and returns them to this panel and to JaniTavern's Console.

A status line shows whether JaniTavern confirmed the change. Use **Sync now** after starting or restarting JaniTavern or signing in to JanitorAI.

If JaniTavern cannot apply the values to the JanitorAI account, it returns HTTP 502 with code `JANITOR_SYNC_FAILED`. Normal chat requests through JaniTavern still use the saved values because each request carries them, but JanitorAI page helpers keep the account values until a sync succeeds.

JaniTavern also reads the account's real JanitorAI context limit from the plan (`9001` tokens on the Free plan, `45005` tokens on janitor+) and shows it in its Generation section and Console. The proxy-side `context_length` field is not the JanitorAI context window and is not editable here.

## Using SillyTavern on another device

Prompt helpers and generation sync work from SillyTavern on another device, such as SillyTavern in Termux on Android:

1. In JaniTavern, tick **Allow connections from other devices on my local network** and save it.
2. On the other device, put JaniTavern's LAN Base URL (for example `http://192.168.1.3:7777/v1`) in **Chat Completion -> Custom -> Base URL**. The extension uses the same URL for helpers and sync.
3. If JaniTavern has an API key set, enter the same key under **Extensions -> JaniTavern Extra -> JaniTavern API key**. If JaniTavern has no API key, leave this field empty.
4. Keep JaniTavern open and signed in to JanitorAI.

When LAN mode is off, the helper and sync endpoints reject requests from another device with HTTP 403. When LAN mode is on and an API key is configured, they reject requests without the matching key with HTTP 401.

Generation changes require JaniTavern to be open and signed in to JanitorAI.

## Notes

- The helper buttons always use JanitorAI's own persona and chat context. They do not add messages to the SillyTavern chat.
- Use **Sync now** after signing in to JanitorAI or restarting either app.
