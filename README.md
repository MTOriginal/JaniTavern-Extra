# JaniTavern Extra

SillyTavern extension for the JaniTavern bridge.

## What it adds

- **Enhance my draft**: rewrites the text in the message box as your persona, keeping the meaning and intent, then puts the polished text back in the message box for review.
- **Write something for me**: turns the note or instruction in the message box into an in-character message written as your persona, then puts it in the message box for review.
- Two checkboxes under **Extensions -> JaniTavern Extra** let you hide either button independently.
- **Temperature** and **Max response tokens** controls under the same panel. Changes are written to SillyTavern's chat completion settings and pushed live to JaniTavern through its local `/jani/generation-settings` endpoint, so you do not need to edit the JaniTavern desktop app by hand.
- A status line shows whether JaniTavern acknowledged the settings, with a **Sync now** button for retrying after JaniTavern starts or restarts.

The helpers use SillyTavern's active chat completion connection and the JaniTavern base URL from that connection. They do not add messages to the chat.

## Requirements

- JaniTavern running with the `/jani/generation-settings` endpoint (restart JaniTavern once after updating it).
- SillyTavern chat completion source set to **Custom (OpenAI-compatible)** pointing at JaniTavern, normally `http://127.0.0.1:7777/v1`, model `janitorai`.
- The JaniTavern endpoint accepts changes only from SillyTavern on the same computer (localhost), or from requests that include JaniTavern's configured API key.

## Install

This folder is already inside SillyTavern's local extensions directory:

`data/default-user/extensions/JaniTavern-Extra`

Reload SillyTavern, then open **Extensions -> JaniTavern Extra** to adjust the buttons and generation controls.

## Notes

- The helper buttons always ask the model to write as the user's persona, not as the character.
- JaniTavern's core request flow is unchanged. The extension only uses the additive local settings endpoint so the desktop app enables generation syncing and stores the values you choose in SillyTavern.
