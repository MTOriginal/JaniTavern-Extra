# JaniTavern Extra

SillyTavern extension for [JaniTavern](https://github.com/MTOriginal/JaniTavern), the desktop bridge that connects SillyTavern to JanitorAI. It adds a compact **JTavern** menu to the chat bar with **Open New Chat**, **Open Chat Page**, **Import Current Chat**, **Enhance**, **Write**, **Swipe**, and **Continue** actions, a **Regenerate** button on a trailing user message, per-message **Live Edit**, **Live Delete**, and **Live Fork** buttons on synced messages (Live Delete and Live Fork apply to both JanitorAI and SillyTavern), a **Chat Management** button beside it with **Character Management**, **Chat Management**, and **Persona Management** tabs for scanning JanitorAI characters with **Full scan** or **Quick scan**, searching and filtering them, importing them into SillyTavern, comparing SillyTavern chats with JanitorAI chats using **Sync Messages** and **Sync Chats**, and marking which SillyTavern characters and chats are synced with JaniTavern, syncing JanitorAI personas and importing them into SillyTavern while matching personas to SillyTavern chats automatically, automatic character/chat/message syncing and automatic linked JanitorAI chat switching when changing SillyTavern chats of the same character, synced **previous / next swipe** arrows with a position counter below the latest character reply, lets you edit JaniTavern's chat behavior and response length settings from SillyTavern, and keeps JanitorAI's temperature and max response tokens in sync with SillyTavern.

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

## Chat Management

A **Chat Management** button appears next to **JTavern** in SillyTavern's chat bar. Clicking it opens a centered window with tabs at the top, a separator below them, and the selected tab's content underneath. The window can be closed with the close button, Escape, or by clicking the dimmed background.

### Character Management

The **Character Management** tab scans your JanitorAI characters, keeps a persistent cache of previously synced characters, and imports the ones you choose into SillyTavern:

1. Choose a scan mode:
   - **Full scan** reads every JanitorAI character, including characters that were synced in earlier scans, and updates the cache.
   - **Quick scan** skips characters already in the synced cache and reads only new ones. Characters skipped by a quick scan are left out of the results list; use **Full scan** to see and rescan them again.

   The extension starts the scan through JaniTavern's `POST /jani/characters/scan` endpoint with `{ "mode": "full" }` or `{ "mode": "quick" }`, then polls `GET /jani/characters/scan/{jobId}` while JaniTavern reads characters one by one. Progress shows how many characters were found, which character is being read, and how many were read, could not be read, or were skipped because they were already synced.
2. JaniTavern collects your owned characters (public and private), your favorites, and every character you have chatted with from the all-character chats endpoint (`/chats/character-chats`, paged until the full list is read), removes duplicates, and reads each character's details, including name, portrait image, and description.
3. JaniTavern stores a persistent synced-character cache (`character-cache.json` in JaniTavern's user data folder) with a record for each readable character it reads (character ID, name, avatar, creator, hidden-definition flag, and sync timestamps). A **Full scan** rescans and updates every cached character; a **Quick scan** excludes cached characters from the scan and results and adds only newly discovered characters to the cache. The cache is available through `GET /jani/characters/cache` and is shown as a synced-cache count and update time in the tab.
4. When the scan finishes, results show the found, read, could-not-read, and skipped counts. Source errors and per-character failures or warnings are listed in the issue panel. Readable characters appear in a list with portrait, name, source and public/private badges, and a description preview, and are selected by default. Each row also shows whether the character has `full details`, `list data only` (when its details could not be read), or `Definition Hidden`.
5. Characters whose definition is hidden by JanitorAI show **Definition Hidden** instead of `full details`, with a **?** help icon. Hover, focus, or tap/click the **?** to see why: the definition cannot be extracted, so after import the prompt fields are empty, there is no initial message, and you must fill the empty fields and add an initial message yourself. Hidden-definition characters still import their readable name, portrait, bio, creator, and tags, and both the import row and the card's creator notes repeat that the definition was hidden.
6. Untick any characters you do not want, then click **Import selected** (there is one import action for the whole selection). For each character, the extension draws the JanitorAI portrait onto a 512x768 PNG character card, embeds a V2 character card with the name, scenario, first message, alternate greetings, example dialogs, creator, tags, and the JanitorAI character ID in `data.extensions.janitavern`, and uploads it through SillyTavern's own `/api/characters/import` endpoint. JanitorAI **Personality** goes into SillyTavern **Description**, and JanitorAI **Bio** goes above the default import note in SillyTavern **Creator's Notes** (`Imported from JanitorAI with JaniTavern Extra.` followed by `Creator: <name>`). SillyTavern's **Personality Summary** is left empty. If the portrait cannot be loaded, a gradient initial card is used instead so the character still imports.
7. Each row shows whether it was imported or failed, and SillyTavern's character list is refreshed after the import finishes.

A **Search...** field sits between **Select all** and the selection summary above the results list and filters the synced characters as you type. Below it, toggle chips filter by character type, one active choice per group:

- **Rating**: **SFW** or **NSFW** (from JanitorAI's `isNsfw`).
- **Visibility**: **Public** or **Private** (from `isPublic`).
- **Ownership**: **Owned** or **Not owned** (owned or chatted characters vs. favorites only).
- **Favorites**: **Favorites** or **Non-favorites**.

Clicking the active chip again clears that group, and different groups combine with AND. Search matches name, creator, description, and tags. While any search or filter is active, **Select all** only changes the visible rows, the selection summary shows the visible selection plus the total, and a **Clear filters** button resets everything.

Characters you do not own may have some prompt fields hidden without the whole definition being hidden (personality, scenario, first message, or example dialogs). Those fields are simply left empty in the imported card; the readable name, portrait, bio, creator, and tags are still imported, and the card notes that some prompt fields may be hidden. Characters whose details cannot be read at all are reported in the issue list instead of being importable.

### Synced markers in SillyTavern

SillyTavern characters and chat messages show a small marker so you can tell at a glance whether they are synced with JaniTavern / JanitorAI:

- A green check means **Synced with JaniTavern / JanitorAI**.
- A red cross means **Not synced with JaniTavern / JanitorAI**.

The marker appears after the character name in the SillyTavern character sidebar and in the header of character messages in chat, grouped with the other message marks just before the message action buttons. A SillyTavern character is considered synced when its card embeds the JanitorAI character ID (as imported by this extension) or when its normalized name matches a character in the synced cache (also matching the creator name when both sides have one). The extension refreshes the markers after scans, imports, cache updates, and SillyTavern character/chat events, and keeps a lightweight copy of the synced-character index in its extension settings so markers still work while JaniTavern is closed.

Chat sync adds a light purple marker in the same message header group, to the left of the green character-sync check:

- A light purple check means **Message synced with JanitorAI**.
- A light purple cross means **Message sync failed**.

The purple chat-sync marker appears on both user and character messages; user messages do not get the green character-sync marker. See **Chat Management tab** below for how messages are compared and when marks are hidden.

### Chat Management tab

The **Chat Management** tab compares SillyTavern chats with JanitorAI chats. It shows the current SillyTavern chat and linked JanitorAI character at the top, a status line with the last result, the two sync buttons, a three-item marker legend, and short help text. It never uploads or changes anything in JanitorAI.

- **Sync Messages** checks the single SillyTavern character chat that is currently open against the JanitorAI chat that is currently open in the JaniTavern window. The extension calls JaniTavern's `POST /jani/chats/messages` with `{}`. JaniTavern reads the open JanitorAI chat and returns its metadata and chronological transcript (`role`, `name`, `text`, `id`, `personaId`, `createdAt`, plus optional `swipes`, `swipeIds`, and `swipeId` for replies and greetings with alternatives), using the same transcript rules as **Import Current Chat**: all reply and greeting alternatives are preserved and continuation chunks are folded into their reply. If no JanitorAI chat is open, JaniTavern returns HTTP 409 and the tab shows the error.
- **Sync Chats** checks every SillyTavern chat belonging to the current character against every JanitorAI chat of that character. The extension lists SillyTavern chats through SillyTavern's `/api/characters/chats` and reads each through `/api/chats/get`. It finds the character's JanitorAI ID from the imported card (`data.extensions.janitavern`) or the synced cache, asks JaniTavern's `POST /jani/chats/list` with `{ "characterId": "<id>" }` for all JanitorAI chats (paged 30 at a time), reads each chat's transcript through `POST /jani/chats/messages` with `{ "chatId": "<id>" }`, and then assigns SillyTavern chats to JanitorAI chats one-to-one. Each pair is scored by how many SillyTavern messages exactly match the JanitorAI transcript (plus match ratio, transcript coverage, and a small bonus for no failures); SillyTavern chats with no shared message are marked failed on every message.

Messages are compared in order against the JanitorAI transcript. Role and text must match after normalization: Unicode NFKC, line endings collapsed, zero-width characters removed, and runs of whitespace collapsed to one space. A SillyTavern message matches when its current text or any of its swipe alternatives matches an alternative in the JanitorAI transcript. Each synced message is marked with a light purple check; each message that is not found gets a light purple cross whose tooltip gives the reason. System messages are skipped, and non-message content such as an opening banner is not part of the compared transcript.

Chat-sync results are stored in the extension settings under `chatSync`, keyed by the character's avatar filename and the SillyTavern chat file name. Each stored message keeps its status, its matched `janitorMessageId`, and hashes of the normalized role and text for every matching swipe alternative. Because of those hashes, editing a synced message or switching to a swipe whose text is not in the JanitorAI transcript hides its mark (and the character-sync position stays intact), while switching among matched swipe alternatives keeps the mark, until the text matches a stored hash again or **Sync Messages** / **Sync Chats** is run again. Stored results and hashes survive SillyTavern reloads, and switching between chats shows each chat's own marks. **Sync Messages** updates only the open chat's record; **Sync Chats** updates records for all of that character's chats.

Chat sync needs JaniTavern open, signed in to JanitorAI, and able to reach JanitorAI; **Sync Messages** additionally needs an open JanitorAI chat, and **Sync Chats** needs a linked JanitorAI character ID (run a Full scan in Character Management or open the character's JanitorAI chat first if the character is not linked). Both work through the same LAN and API-key rules as the other JaniTavern endpoints.

### Persona Management tab

The **Persona Management** tab syncs your JanitorAI personas with SillyTavern and keeps the persona used for each chat in step:

1. Click **Sync Personas**. The extension calls `GET /jani/personas`, which reads your JanitorAI personas, and lists each persona with its image, name, and description. Existing SillyTavern personas with the same name are matched and linked automatically; previously imported personas stay linked by their SillyTavern avatar ID. Sync results, links, and per-chat persona choices persist across reloads.
2. Tick the personas you want and click **Import selected**. For each selected persona, the extension downloads its JanitorAI image (or draws a fallback initial image when the portrait cannot be fetched), uploads it through SillyTavern's `/api/avatars/upload`, creates the persona with `initPersona` using the JanitorAI name and description, and links the new SillyTavern avatar to that JanitorAI persona.
3. When you switch SillyTavern chats, the extension restores that chat's linked persona, updates SillyTavern's active persona even if SillyTavern auto-selected its default persona for the chat, and calls `POST /jani/personas/select` with `{ "personaId", "chatId" }` so JaniTavern selects the matching persona for that JanitorAI chat and for new JanitorAI chats.
4. Changing the active persona in SillyTavern, importing personas, and opening a new chat or chat page also pushes the persona to JaniTavern through `POST /jani/personas/select`. JaniTavern uses the selection for new chats and applies it to the matching open JanitorAI chat when its chat ID matches.

`GET /jani/personas` returns `{ "ok": true, "personas": [{ "id", "name", "description", "appearance", "avatar", "avatarUrl", "pronouns" }], "activePersonaId", "selectedPersonaId" }`. `POST /jani/personas/select` accepts `{ "personaId": "<id>" | null, "chatId": "<JanitorAI chat id>" | null }`; a null `personaId` selects the JanitorAI profile persona, and a null `chatId` sets the default persona for new chats without changing another open chat. Both endpoints use the same LAN and API-key rules as the other JaniTavern endpoints.

### Automatic sync

The **Automatic sync** group under **Extensions -> JaniTavern Extra** keeps character, chat, and message sync running in the background. All automatic features are on by default, intervals are whole minutes from 1 to 1440, and each feature can be turned off separately:

- **Auto Character Sync** runs a Full or Quick scan on its interval (default every 30 minutes). The scan type follows the **Scan type** select in the group and also follows the last **Full scan** or **Quick scan** button you used in Character Management. Automatic scans update the synced-character cache and markers in the background without opening Chat Management or showing completion toasts.
- **Auto Chat Sync** matches every SillyTavern chat of the current character against that character's JanitorAI chats on its interval (default every 15 minutes), using the same `/jani/chats/list` and `/jani/chats/messages` endpoints as **Sync Chats**. It refreshes chat links, message markers, and per-chat personas.
- **Auto Messages Sync** checks the current SillyTavern chat after every character reply and/or on its interval (both on by default; interval default every 5 minutes). When the chat already has a linked JanitorAI chat ID from an earlier sync, the automatic check sends that `chatId`, so it does not require the JanitorAI window to be showing the same chat. A chat without a stored link falls back to the open JanitorAI chat.
- **Open the linked JanitorAI chat when switching SillyTavern chats** is on by default. When you switch between chats of the same SillyTavern character, the extension looks up the selected chat's stored JanitorAI chat ID and calls `POST /jani/open-chat` with that `characterId` and `chatId`, so the JaniTavern window opens the matching JanitorAI chat. Switching characters, chats with no stored link, and group chats are left alone.

Automatic sync never overlaps a manual sync or another run of the same feature; if a run is already in progress, the background check skips that pass. The status line in the group summarizes the active schedule and the latest automatic result. Automatic sync uses the same Base URL, LAN rules, and API key as the manual actions and needs JaniTavern open and signed in to JanitorAI; failures appear in the status line without interrupting SillyTavern.

## JTavern menu

A single **JTavern** button appears in SillyTavern's chat bar. Clicking it opens a compact vertical menu with seven actions, divided into chat management and writing tools:

- **Open New Chat** opens a new chat in SillyTavern and a new chat in JanitorAI for the selected character, then switches the JanitorAI window to the new chat.
- **Open Chat Page** checks that the current SillyTavern character is synced with JanitorAI and opens that character's latest JanitorAI chat in the JaniTavern browser window, creating and opening a new chat when the character has no JanitorAI chats yet.
- **Import Current Chat** exports the open JanitorAI chat as an HTML transcript and conversation JSON, imports the conversation as a SillyTavern chat for the selected character, and opens it.
- **Enhance** sends the message box text to the **Enhance my draft** action in the open JanitorAI character chat, clicks **Keep** when JanitorAI finishes, and puts the kept text back in the SillyTavern message box for review.
- **Write** does the same with JanitorAI's **Write something for me** action, using the message box text as the note.
- **Swipe** regenerates the last reply in the open JanitorAI chat and streams it into SillyTavern as a new swipe alternative.
- **Continue** continues the last reply in the open JanitorAI chat and streams only the appended text into the same SillyTavern message.

**Open New Chat** and **Import Current Chat** appear above **Enhance**, **Write**, **Swipe**, and **Continue**, separated by a divider.

The last user message shows **Regenerate** when no character reply follows it, so you can retry after a failed or empty JanitorAI reply. Every user and character message after the initial greeting has an action bar at the top of its message block with **Live Edit** and **Live Fork** buttons; user messages also have **Live Delete**. Clicking **Live Edit** opens SillyTavern's own message editor for that exact message; when you confirm the edit, the extension saves the edited text to SillyTavern and updates the matching synced message in the open JanitorAI chat. **Live Delete** asks a simple confirmation question and then removes the target user message and everything after it in both apps. **Live Fork** runs without confirmation, forks the message into a new JanitorAI chat, and creates and opens a SillyTavern branch with the selected swipe preserved. The initial greeting has no live action bar because JanitorAI cannot match it safely.

A small **< 1/2 >** swipe bar also appears at the bottom-left of the latest SillyTavern character reply. The arrows move to the previous or next swipe in SillyTavern and move the open JanitorAI chat to the matching reply alternative at the same time. On the initial greeting before any user message, the arrows sync SillyTavern's first-message swipes with JanitorAI's alternate greetings instead. Clicking **>** on the last SillyTavern swipe runs the same flow as the menu **Swipe** action and generates a new swipe.

Each menu action can be hidden under **Extensions -> JaniTavern Extra**, and the **Live message actions** group has a master toggle for the trailing-user Regenerate button and all per-message Live Edit, Live Delete, and Live Fork buttons. The menu closes when you click outside it, press Escape, or choose an action.

### Open New Chat

**Open New Chat** starts a fresh chat in both SillyTavern and JanitorAI, then navigates the JanitorAI window to the new JanitorAI chat. It works with SillyTavern set to **Custom (OpenAI-compatible)** with JaniTavern's Base URL, a single character selected (not a group), and JanitorAI open on a character chat.

1. The extension calls JaniTavern's `POST /jani/new-chat` endpoint. JaniTavern creates a new JanitorAI chat for the current character and persona, updates the active target, and switches the JanitorAI window to it regardless of the **Switch the JanitorAI window to each new chat** setting.
2. The extension then asks SillyTavern to start a new chat for the selected character using SillyTavern's own new-chat flow.

### Open Chat Page

**Open Chat Page** checks that the current SillyTavern character is synced with a JanitorAI character, then opens that character's latest JanitorAI chat in the JaniTavern browser window. If the character has no JanitorAI chats yet, JaniTavern creates a new chat and opens it. It works with SillyTavern set to **Custom (OpenAI-compatible)** with JaniTavern's Base URL and a single character selected (not a group), and does not require open-chat mode.

1. The extension resolves the selected SillyTavern character to its linked JanitorAI character ID (from the imported card or the synced character cache) and calls JaniTavern's `POST /jani/open-chat` endpoint with the character ID and name.
2. JaniTavern lists that character's JanitorAI chats. If one exists, it picks the most recently updated one; if none exists, it creates a new chat for the character using the current persona. It then updates the active target, focuses or reopens the JaniTavern window, and navigates it to that chat. The status line says whether an existing latest chat was opened or a new chat was created and opened. If the character is not synced or JaniTavern cannot create or open the chat, the extension shows an error instead.

### Import Current Chat

**Import Current Chat** copies the conversation from the JanitorAI chat that is currently open in the JaniTavern window into a new SillyTavern chat for the selected character. It works with SillyTavern set to **Custom (OpenAI-compatible)** with JaniTavern's Base URL, and a single character selected (not a group).

1. The extension calls JaniTavern's `POST /jani/import-current-chat` endpoint. JaniTavern reads the open JanitorAI chat, exports its messages as an HTML transcript, and restructures that transcript into SillyTavern's JSON chat format. The import includes the latest JanitorAI message, every reply alternative and alternate greeting as swipe alternatives, the active swipe from the open JanitorAI page when available, and continuation chunks folded into the reply they continue.
2. The extension builds a native SillyTavern JSONL chat with `swipes` and `swipe_id` fields and submits it to SillyTavern's own `/api/chats/import` endpoint (`file_type=jsonl`) for the selected character. SillyTavern saves the chat file with the swipes intact.
3. The extension opens the imported chat automatically on the active swipe.

### Enhance and Write

These helpers do not call SillyTavern's prompt generator and do not add messages to the SillyTavern chat. SillyTavern sends the message box text to JaniTavern's `POST /jani/helper` endpoint, and JaniTavern drives the real JanitorAI page:

1. It writes the draft into the open JanitorAI composer.
2. It opens JanitorAI's **Commands** menu and clicks the matching action.
3. It waits for the result, clicks **Keep**, and reads the kept text.
4. The kept text replaces the SillyTavern message box text only if the message box did not change while the helper was running.

If the helper times out or fails, JaniTavern restores the original JanitorAI composer text. The JanitorAI window must stay open on a signed-in character chat while a helper runs.

### Swipe

**Swipe** needs JaniTavern in open-chat mode: turn off **Start a new JanitorAI chat for every prompt** in JaniTavern's Settings or in **Extensions -> JaniTavern Extra -> JaniTavern settings**. SillyTavern must be set to **Custom (OpenAI-compatible)** with JaniTavern's Base URL, and the last SillyTavern message must be a character reply.

The extension does not try to guess swipes from repeated prompt text. Instead, it:

1. Calls JaniTavern's `POST /jani/regenerate` endpoint to arm the next open-chat SillyTavern request as a swipe.
2. Starts a new SillyTavern swipe on the last reply.
3. When SillyTavern sends that generation request, JaniTavern clicks JanitorAI's **Regenerate last answer** button (or moves to the end of the reply alternatives and clicks the next-reply button) and streams the new reply back into SillyTavern.

The extension cancels the armed swipe when the action finishes or fails to start. The armed swipe also expires on JaniTavern after one minute. Normal SillyTavern requests are never turned into swipes automatically.

### Continue

**Continue** uses the same requirements as Swipe: JaniTavern in open-chat mode, SillyTavern set to **Custom (OpenAI-compatible)** with JaniTavern's Base URL, and the last SillyTavern message must be a visible character reply that is not currently being edited.

1. Calls JaniTavern's `POST /jani/continue` endpoint to arm the next open-chat request as a continuation. Arming a continue clears any pending swipe arm, and arming a swipe clears any pending continue arm.
2. Asks SillyTavern to continue the last reply using its native continue generation. If the SillyTavern message box has a draft, the extension temporarily clears it so SillyTavern does not send the draft as a new user message, then restores the draft afterwards unless you typed something new.
3. When SillyTavern sends that generation request, JaniTavern clicks JanitorAI's **Continue** control on the latest bot message and streams only the newly appended part of the reply back into the same SillyTavern message.

The extension cancels the armed continuation when the action finishes or fails to start. The armed continuation also expires on JaniTavern after one minute. Normal SillyTavern requests are never turned into continuations automatically.

### Regenerate, Live Edit, Live Delete, and Live Fork

The last message after the initial greeting also gets a **Regenerate** button when it is a user message with no character reply after it. After an open SillyTavern chat is synced with JanitorAI using **Sync Messages** or **Sync Chats**, every user and character message after the initial greeting shows a small action bar at the top of its message block. The bar contains **Live Edit** and **Live Fork** on both user and character messages, plus **Live Delete** on user messages only. Each bar records the message's synced state, and the actions require JaniTavern in open-chat mode and SillyTavern set to **Custom (OpenAI-compatible)** with JaniTavern's Base URL.

If a message is not synced, or its sync status is stale or failed, clicking **Live Edit**, **Live Delete**, or **Live Fork** shows a warning with the sync failure reason and does not send a request to JaniTavern or open an editor. Run **Sync Messages** in **Chat Management** first. **Regenerate** works on the trailing user message even when it is not synced. The initial greeting has no action bar because JanitorAI cannot match it safely.

#### Regenerate

**Regenerate** appears only when the last SillyTavern message is a user message with no character reply after it, such as after a failed, stopped, or empty JanitorAI generation. It requires JaniTavern in open-chat mode (**Start a new JanitorAI chat for every prompt** off), SillyTavern set to **Custom (OpenAI-compatible)** with JaniTavern's Base URL, and a single character chat (not a group), and it is disabled while SillyTavern or the extension is generating, swiping, or editing.

1. The extension calls JaniTavern's `POST /jani/regenerate` endpoint to arm the next open-chat request as a regeneration, then runs SillyTavern's regenerate flow on the trailing user message.
2. On the next chat completion JaniTavern clicks JanitorAI's **Regenerate last answer** control under that same user message and streams the new reply back to SillyTavern as a new character message, leaving the user message intact.
3. The extension cancels the one-shot arm when the action finishes or fails, and reports `Regenerate finished. Review the new reply.` on success. If JaniTavern is unreachable, the character is a group, the app is set to start a new chat for every prompt, or no reply arrives, the status line shows the reason and the user message stays ready to retry.

#### Live Edit

**Live Edit** works on any synced user or character message after the initial greeting. Clicking it opens SillyTavern's own message editor for that exact message and remembers the message ID, its role, the original text, the active swipe index, and the synced JanitorAI message ID when it matches the active alternative.

1. Clicking **Live Edit** opens SillyTavern's own message editor for the message whose button was clicked. You can edit the text as usual.
2. Confirm with SillyTavern's green check mark. SillyTavern saves the edited text to the message and closes its editor.
3. The extension sends the saved text, original text, chat ID, message ID, role, and swipe index to JaniTavern's `POST /jani/edit` endpoint. JaniTavern finds the matching message in the open JanitorAI chat by its synced message ID or by role and normalized original text, switches to the matching alternative if needed, opens its editor, replaces the text, and confirms with the green tick.
4. After JaniTavern updates the message, the extension updates the stored sync entry's hashes and JanitorAI message ID so the edited message stays marked as synced. If the current SillyTavern swipe is not the alternative stored as the primary sync hash, the extension lets JaniTavern match the alternative by text instead of sending a mismatched message ID.

If the edited SillyTavern swipe has no matching alternative in JanitorAI, or JaniTavern rejects the edit or is unreachable, the edit stays saved in SillyTavern and the extension shows an error telling you that JanitorAI was not updated. If you cancel SillyTavern's editor, nothing is sent to JaniTavern. Ordinary SillyTavern edits that were not started from **Live Edit** are not sent to JanitorAI.

#### Live Delete

**Live Delete** appears only on synced user messages. Clicking it opens a simple confirmation popup, "Are you sure you want to delete this message?", with **Delete** and **Cancel** buttons. Cancel leaves both apps unchanged. After you confirm, the extension sends the target chat ID, synced JanitorAI message ID, role, and original text to JaniTavern's `POST /jani/delete` endpoint.

1. JaniTavern locates the matching JanitorAI user message in the open chat, scrolls it into view, hovers it, clicks its **Delete** button, and confirms the **Delete Message** dialog.
2. JanitorAI deletes that message and every message after it in the JanitorAI chat.
3. The extension then removes the target SillyTavern message and every message after it from the open SillyTavern chat, saves the chat, and removes the sync records at and after the target message. The status line reports how many messages were removed from each app.
4. If JanitorAI succeeds but SillyTavern cannot remove the matching messages, the extension marks the affected sync entries failed with the reason `Deleted from JanitorAI by Live Delete.` and shows an error. If JaniTavern rejects the delete, neither chat is changed.

#### Live Fork

**Live Fork** works on synced user and character messages after the initial greeting and runs immediately without a confirmation popup. It sends the target chat ID, synced JanitorAI message ID, role, and original text to JaniTavern's `POST /jani/fork` endpoint.

1. JaniTavern locates the matching JanitorAI message in the open chat, scrolls it into view, hovers it, opens its **More actions** menu, and clicks **Fork into new chat**.
2. The extension then creates a SillyTavern branch containing the target message and all earlier history, preserving the selected swipe, and opens the new branch chat.
3. The status line names both the new JanitorAI chat and the SillyTavern branch. The original chat's stored sync records are unchanged; run **Sync Messages** in the new chats before using further live actions there.

### Empty reply cleanup

If JaniTavern stops, fails, or returns no text before producing a character reply, the extension removes the empty or `...` placeholder SillyTavern leaves behind so no blank character message remains. Cleanup runs for normal replies, **Regenerate**, **Swipe**, and **Continue** when SillyTavern is pointed at JaniTavern, including streaming errors, stopped streams, non-streaming failures, and blank responses.

Cleanup only removes a blank message or swipe that the failed generation added. Existing reply text, valid earlier content, reasoning, tool-call, media, and file payloads are kept: a blank **Continue** leaves the existing message unchanged, and a blank **Swipe** deletes only the new blank swipe while keeping prior swipes. After cleanup, the trailing user message shows **Regenerate** so you can retry.

### Synced swipe arrows

The **<** and **>** swipe arrows sit in a small bar at the bottom-left of the latest SillyTavern character reply, with a counter such as `1/2` between them. The bar needs the same setup as **Swipe**: JaniTavern in open-chat mode (**Start a new JanitorAI chat for every prompt** off) and SillyTavern set to **Custom (OpenAI-compatible)** with JaniTavern's Base URL.

- **<** moves SillyTavern to the previous swipe and calls `POST /jani/swipe` with `{ "direction": "previous" }` so JanitorAI moves to the previous reply alternative too. It is disabled on the first swipe.
- **>** moves to the next existing swipe in SillyTavern and calls `POST /jani/swipe` with `{ "direction": "next" }` so JanitorAI moves to the next reply alternative too.
- On the last SillyTavern swipe, **>** behaves exactly like the **Swipe** menu action: it arms `POST /jani/regenerate`, starts a new SillyTavern swipe, and lets JaniTavern generate the new reply alternative in JanitorAI. The new swipe is added and the existing swipes are kept.
- JanitorAI's reply must already have the target alternative; navigation never generates a new alternative. JaniTavern returns an error if the JanitorAI arrow is missing, disabled, or the target does not exist. If only one side moves, the extension reports which side failed and keeps the change that succeeded.
- The arrows are disabled while SillyTavern or JaniTavern Extra is busy, generating, swiping, or editing.

## JaniTavern settings

The **JaniTavern settings** group under **Extensions -> JaniTavern Extra** loads the running app's chat behavior and response length through `GET /jani/app-settings` and saves each change immediately through `POST /jani/app-settings`:

- **Start a new JanitorAI chat for every prompt** (`sendNewChat`)
- **Send SillyTavern Whole Prompt** (`sendWholePrompt`)
- **Switch the JanitorAI window to each new chat** (`redirectToNewChat`)
- **Response length** (`shortResponses`: **Standard** or **Shorter**)

The values are validated, written to JaniTavern's `settings.json`, and broadcast live to JaniTavern's Settings dialog and status summary. **Response length** matches JanitorAI's Provider response length setting: Standard uses normal replies and Shorter asks JanitorAI for shorter replies. Changing it saves in JaniTavern and syncs to the signed-in JanitorAI account; if that sync fails, the local setting stays saved and JaniTavern logs a warning. Connection settings (port, API key, LAN access) and the temperature request-override toggle stay in JaniTavern's own Settings and cannot be changed remotely.

The group uses the same Base URL and API key as the other actions, so it works from SillyTavern on another device when LAN mode and the API key are configured. If JaniTavern is unreachable or rejects the request, the status line shows the reason and the control reverts to the last saved value. Click **Reload** after starting or restarting JaniTavern or changing its connection settings.

## Generation controls

**Temperature** and **Max response tokens** under **Extensions -> JaniTavern Extra** write to SillyTavern's chat completion settings and push the values live to JaniTavern through its `POST /jani/generation-settings` endpoint. JaniTavern applies them to the signed-in JanitorAI account through the open page when available, with a `PATCH /hampter/api-settings` fallback, reads back the effective values, and returns them to this panel and to JaniTavern's Console.

A status line shows whether JaniTavern confirmed the change, including the confirmed response length. Use **Sync now** after starting or restarting JaniTavern or signing in to JanitorAI. **Response length** is changed in the **JaniTavern settings** group above instead of here.

If JaniTavern cannot apply the values to the JanitorAI account, it returns HTTP 502 with code `JANITOR_SYNC_FAILED`. Normal chat requests through JaniTavern still use the saved values because each request carries them, but JanitorAI page helpers keep the account values until a sync succeeds.

JaniTavern also reads the account's real JanitorAI context limit from the plan (`9001` tokens on the Free plan, `45005` tokens on janitor+) and shows it in its Generation section and Console. The proxy-side `context_length` field is not the JanitorAI context window and is not editable here.

## Using SillyTavern on another device

The JTavern menu actions (including Open New Chat, Open Chat Page, Import Current Chat, Swipe, and Continue), trailing-user Regenerate, Chat Management Full/Quick character scans, synced-cache refresh, imports, persona sync and selection (through `/jani/personas` and `/jani/personas/select`), chat sync (Sync Messages / Sync Chats through `/jani/chats/messages` and `/jani/chats/list`), automatic character/chat/message sync, automatic linked chat switching, per-message Live Edit, Live Delete, and Live Fork, the synced swipe arrows, JaniTavern settings, and generation sync work from SillyTavern on another device, such as SillyTavern in Termux on Android:

1. In JaniTavern, tick **Allow connections from other devices on my local network** and save it.
2. On the other device, put JaniTavern's LAN Base URL (for example `http://192.168.1.3:7777/v1`) in **Chat Completion -> Custom -> Base URL**. The extension uses the same URL for menu actions, JaniTavern settings, and sync.
3. If JaniTavern has an API key set, enter the same key under **Extensions -> JaniTavern Extra -> JaniTavern API key**. If JaniTavern has no API key, leave this field empty.
4. Keep JaniTavern open and signed in to JanitorAI.

When LAN mode is off, the menu action, JaniTavern settings, and sync endpoints reject requests from another device with HTTP 403. When LAN mode is on and an API key is configured, they reject requests without the matching key with HTTP 401.

Generation changes require JaniTavern to be open and signed in to JanitorAI.

## Notes

- **Open New Chat** starts a new JanitorAI chat even when **Switch the JanitorAI window to each new chat** is off, and starts a matching new chat in SillyTavern. When Persona Management has synced personas, it uses the current SillyTavern chat's linked JanitorAI persona; otherwise it uses the persona currently selected in JanitorAI.
- **Import Current Chat** imports the chat that is open in the JanitorAI window, not a chat that was just generated without switching to it. It includes the latest JanitorAI message, keeps reply and greeting alternatives as swipes with the active one selected, folds continuations, and the imported message count matches what JanitorAI displays. SillyTavern chat import does not support group chats.
- **Enhance** and **Write** always use JanitorAI's own persona and chat context. They do not add messages to the SillyTavern chat.
- **Swipe** adds a new swipe alternative from JanitorAI's open chat to the last SillyTavern reply. Stop SillyTavern's generation if you want to cancel waiting for it.
- **Continue** appends JanitorAI's continuation text to the same SillyTavern message. Stop SillyTavern's generation if you want to cancel waiting for it.
- **Open Chat Page** works for any synced character, requires a single selected SillyTavern character (not a group), and opens the character's most recently updated JanitorAI chat in the JaniTavern window; if the character has no JanitorAI chats yet, it creates and opens a new one. It does not change either SillyTavern chat.
- **Regenerate** appears on the last user message when no character reply follows it, works after failed, stopped, or empty replies, and requires open-chat mode and the Custom (OpenAI-compatible) JaniTavern endpoint. Blank or `...` character messages left by a failed, stopped, or empty JaniTavern generation are cleaned up automatically while existing text and earlier swipes are preserved.
- **Live Edit**, **Live Delete**, and **Live Fork** appear on synced messages after the initial greeting; **Live Delete** is user-only, and the initial greeting is skipped because JanitorAI cannot match it safely. **Live Edit** uses SillyTavern's own editor and saves to JanitorAI when you confirm, targeting the exact synced JanitorAI message and matching alternative. **Live Delete** asks a simple confirmation question, then removes the user message and everything after it in both JanitorAI and SillyTavern and clears the affected sync records. **Live Fork** runs without confirmation, forks the JanitorAI message into a new chat, and creates and opens a SillyTavern branch with the selected swipe preserved; the original sync records are unchanged, so run Sync Messages in the new chats before further live actions. All three scroll the matching JanitorAI message into view before acting, require a synced message, and show a warning without acting when it is not synced.
- The **swipe arrows** move SillyTavern and the open JanitorAI chat between existing reply alternatives, or between alternate greetings on the initial greeting; **>** on the last SillyTavern swipe generates a new swipe like the menu **Swipe** action.
- **Persona Management** needs JaniTavern open and signed in to JanitorAI to read personas and push the selected persona. SillyTavern keeps the synced persona list, persona links, and per-chat persona choices locally, so returning to a previously linked SillyTavern chat still restores its persona even before JaniTavern answers. Imported personas are regular SillyTavern personas available in SillyTavern's persona picker.
- **Automatic sync** runs in the background using the same JaniTavern endpoints and connection settings as the manual Chat Management actions. Auto Character Sync runs the chosen Full or Quick scan (default every 30 minutes), Auto Chat Sync refreshes every chat of the current character (default every 15 minutes), Auto Messages Sync runs after each reply and/or on its interval (default every 5 minutes), and switching between chats of the same SillyTavern character opens that chat's linked JanitorAI chat in JaniTavern. All of these are on by default and can be disabled or given a different interval under **Extensions -> JaniTavern Extra -> Automatic sync**.
- **Chat Management** needs JaniTavern open and signed in to JanitorAI for scans, cache refreshes, and chat sync; SillyTavern character markers still use the locally saved synced index while JaniTavern is closed. **Full scan** rereads owned public and private characters, favorites, and every character you have chatted with, updates the persistent synced cache, and lists all readable characters; **Quick scan** skips characters already in the cache and lists only new ones. A character found in more than one place is listed once with all of its sources. Non-owned characters can have some hidden prompt fields, and characters whose whole definition is hidden show **Definition Hidden** with a **?** note: their prompt fields and initial message stay empty, so fill them and add an initial message yourself after import. JanitorAI **Personality** becomes SillyTavern **Description**, JanitorAI **Bio** becomes the top of **Creator's Notes** above the default import note, and **Personality Summary** stays empty. Imported cards embed the JanitorAI character ID in `data.extensions.janitavern`; the character sidebar and character chat messages show a green check when synced with JaniTavern / JanitorAI and a red cross when not.
- **Sync Messages** compares the open SillyTavern chat with the JanitorAI chat open in the JaniTavern window, and **Sync Chats** compares every SillyTavern chat of the character with all of that character's JanitorAI chats. The comparison is content-based and checks every swipe alternative: matching swipe text is synced, while messages that were edited or regenerated on one side, or messages that only exist in a local branch, are reported as failed instead of being copied anywhere. Failed messages keep a light purple cross so you can see exactly which messages need attention; editing to unmatched text or switching to an unmatched swipe hides the mark, while switching between matching swipe alternatives keeps it.
- Use **Sync now** after signing in to JanitorAI or restarting either app.

## Changelog

See [CHANGELOG.txt](CHANGELOG.txt) for the release history and what was added, changed, or removed in each version.
