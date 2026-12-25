# JaniTavern Extra

SillyTavern extension for the JaniTavern bridge.

## What it adds

- **Enhance my draft**: sends the text in the SillyTavern message box to the real **Enhance my draft** action in the open JanitorAI character chat, clicks **Keep** when JanitorAI finishes, and puts the kept text back in the SillyTavern message box for review.
- **Write something for me**: does the same with JanitorAI's real **Write something for me** action, using the note in the message box as the prompt.
- Two checkboxes under **Extensions -> JaniTavern Extra** let you hide either button independently.
- **Temperature** and **Max response tokens** controls under the same panel. Changes are written to SillyTavern's chat completion settings and pushed live to JaniTavern through its local `/jani/generation-settings` endpoint. JaniTavern applies them to your JanitorAI account for normal chat requests and page helpers, and returns the effective values it read back.
- A status line shows whether JaniTavern confirmed the settings, with a **Sync now** button for retrying after JaniTavern starts or restarts.

## How the helpers work

The buttons do not call SillyTavern's prompt generator and do not change the chat messages or SillyTavern's prompt settings. SillyTavern sends the message box text to JaniTavern's local `/jani/helper` endpoint. JaniTavern writes that text into the open JanitorAI composer, opens the JanitorAI Commands menu, clicks the matching helper action, waits for the result, and clicks **Keep**. The kept text comes back to SillyTavern and replaces the message box text only if the message box did not change while the helper was running.

## Requirements

- JaniTavern open on the same computer, with the JanitorAI window signed in and a character chat open and ready. The JanitorAI page performs the helper work, so the JanitorAI window must be able to reach JanitorAI.
- SillyTavern chat completion source set to **Custom (OpenAI-compatible)** pointing at JaniTavern, normally `http://127.0.0.1:7777/v1`, model `janitorai`.
- The JaniTavern endpoint accepts prompt helpers only from SillyTavern on the same computer. Generation settings changes are accepted only from SillyTavern on the same computer, or from requests that include JaniTavern's configured API key.

## Install

This folder is already inside SillyTavern's local extensions directory:

`data/default-user/extensions/JaniTavern-Extra`

Reload SillyTavern, then open **Extensions -> JaniTavern Extra** to adjust the buttons and generation controls.

## Notes

- The helper buttons always use JanitorAI's own persona and chat context. They do not add messages to the SillyTavern chat.
- If JaniTavern reports that the settings could not be applied to your JanitorAI account, normal chat requests through JaniTavern still use the saved values because each request carries them directly. Page helpers keep using the account values until the sync succeeds.
- Click **Sync now** after signing in to JanitorAI or restarting either app.
