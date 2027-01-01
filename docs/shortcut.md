# Keyboard and mouse shortcuts

Every binding in the BabyPanda terminal UI. Which component reacts to a key is
decided by **focus**: `Tab` moves focus between the chat area and the prompt
box, and a component only listens while it holds focus (or, for the menus,
while it is open).

## Global

Active everywhere, regardless of focus.

| Key      | Action                                                            |
| -------- | ----------------------------------------------------------------- |
| `Tab`    | Switch focus between the chat area and the prompt box             |
| `Esc`    | Close the slash menu if it is open; otherwise drop focus entirely |
| `Ctrl+C` | Exit BabyPanda — asks first if background processes are running   |

## Prompt box

Active while the prompt box has focus.

### Editing

| Key           | Action                                                                |
| ------------- | --------------------------------------------------------------------- |
| `Enter`       | Submit the prompt                                                     |
| `Ctrl+J`      | Insert a newline                                                      |
| `Shift+Enter` | Insert a newline — only on terminals with the Kitty keyboard protocol |
| `Alt+Enter`   | Insert a newline — only if the terminal does not intercept it         |
| `←` / `→`     | Move the cursor one character                                         |
| `↑` / `↓`     | Move the cursor one visual line, keeping the display column           |
| `Backspace`   | Delete the character before the cursor                                |
| `Delete`      | Delete the character after the cursor                                 |
| `Ctrl+W`      | Delete the word before the cursor                                     |
| `Ctrl+U`      | Delete from the cursor to the start of the line                       |
| `Ctrl+K`      | Delete from the cursor to the end of the line                         |
| `Ctrl+Z`      | Undo                                                                  |
| `Ctrl+Y`      | Redo                                                                  |
| `Ctrl+L`      | Clear the whole prompt box                                            |
| `Ctrl+O`      | Paste an image from the clipboard as a chip (Linux/WSL)               |

`Ctrl+J` is the newline key to rely on. Terminals without the Kitty keyboard
protocol send `Shift+Enter` as a bare carriage return, which is
indistinguishable from `Enter`, and many terminals swallow `Alt+Enter` as a
window shortcut before it ever reaches the application.

### View selector

The row above the input appears once a subagent has been spawned this session,
and names the transcript the chat area is showing.

| Key       | Action                                                     |
| --------- | ---------------------------------------------------------- |
| `↑` / `↓` | Cycle the offered view: `main`, then each subagent by name |
| `Enter`   | Open the offered view                                      |

The two keys belong to the selector only while the prompt is empty. With text
in the box they move the cursor and submit, exactly as they always have.

The prompt belongs to the parent agent, so while a subagent view is open the
box is disabled: it shows why it is quiet, and nothing typed reaches it. The
selector keeps working in that state — even with text still in the prompt —
so the box is never a dead end. Switching back to `main` re-enables it, with
whatever was typed still there.

### Scrolling

| Key                   | Action                                                       |
| --------------------- | ------------------------------------------------------------ |
| Mouse wheel           | Scroll three rows per notch (only while the box has focus)   |
| `PageUp` / `PageDown` | Scroll one viewport, minus one row of overlap                |
| `Home`                | Jump to the very start of the content and scroll to the top  |
| `End`                 | Jump to the very end of the content and scroll to the bottom |

The box wraps long lines instead of scrolling horizontally, so there is no
horizontal scrolling to do. A one-column scrollbar appears on the right edge
only when the content is taller than the box.

### Pasting

Pastes arrive through bracketed paste mode, so a multi-line paste is inserted
as one action and its newlines are normalised.

- A paste that would occupy **more than two visual rows** collapses into a
  single chip, for example `[Pasted text #1 · 159 lines · 2.4 KB]`.
- A shorter paste is inserted as ordinary text.
- **Pasting identical content again, with no other input in between, expands
  the most recent chip** back into the real text it came from. This is the only
  way to read a chip's contents.
- A third paste of the same content creates a new chip, leaving one expanded
  copy and one collapsed chip.

A collapsed chip is atomic: the cursor cannot come to rest inside one, and one
`Backspace` or `Delete` removes it whole. An expanded chip is ordinary text and
edits character by character.

### Pasting images

`Ctrl+O` reads the clipboard image and inserts it as a one-row chip, for
example `[🖼 image-1.png · 1920×1080 · 1.2 MB]`. The key is `Ctrl+O` rather
than `Ctrl+V` because terminals (Windows Terminal included) bind `Ctrl+V` to
their own text paste and never forward it; text pasting stays on bracketed
paste as described above.

- The reader is Linux/WSL-only: it tries `wl-paste`, then `xclip`, then falls
  back to `powershell.exe` through WSL interop, which re-encodes the image as
  a PNG at its original resolution (nothing is downscaled). Any source is
  capped at 20 MB of image data; a larger image is rejected.
- Both kinds of copy work: image data (a screenshot, or a browser's _Copy
  image_) and a file copied in Explorer, which puts only a path on the
  clipboard — the fallback then reads the file back from disk and re-encodes
  it as PNG. Copying a non-image file still shows "No image on clipboard".
- **Several images at once**: select several image files in Explorer and copy
  them, and one `Ctrl+O` inserts them all as consecutive chips, numbered in
  clipboard order (`image-1.png`, `image-2.png`, …). One undo removes the whole
  batch. A selection is capped at 10 images per paste, and the toast says so
  when the cap bites.
- A clipboard holding no image just shows a "No image on clipboard" notice.
- An image chip is atomic like a paste chip (the cursor cannot enter it, one
  `Backspace`/`Delete` removes it, undo/redo works), but it never expands.
- The prompt keeps an `[image: image-N.png]` placeholder where the chip sits,
  so the model can correlate the text with the images. Submitting sends the
  message as text plus image parts (base64 data URLs); nothing is written to
  disk — the data URL lives in the message content stored in the database.
- The chat shows each image as its full chip (name, dimensions, size) in
  place of its placeholder, both live and after a history reload. There are no
  inline thumbnails.
- Slash **commands** cannot carry images (submit is blocked with a notice). A
  **skill invocation** can: the images become part of the user message that
  follows the skill, never of the skill's arguments.

## Chat area

Active while the chat area has focus.

| Key         | Action                                          |
| ----------- | ----------------------------------------------- |
| `↑` / `↓`   | Move focus between message groups               |
| `y`         | Copy the focused message group to the clipboard |
| `Space`     | Expand or collapse the focused reasoning block or tool-call group |
| Mouse wheel | Scroll the conversation                         |

Wheel scrolling chains outwards: once the innermost region under the cursor is
exhausted, the remainder passes to the next one out, so a diff viewer scrolled
to its end hands the rest of the wheel to the chat.

These keys act on whichever transcript is on screen, so they work in a
subagent view too: the arrows walk its message groups, `Space` folds its
reasoning and tool-call blocks, and `y` copies from it.

## Menus

### Slash menu

Opens as soon as the prompt starts with `/`.

| Key                     | Action                                         |
| ----------------------- | ---------------------------------------------- |
| `↑` / `↓`, or `j` / `k` | Move the selection                             |
| `Enter`                 | Complete the selected entry without submitting |
| `1` – `9`               | Select an entry by its number                  |
| `Esc`                   | Close the menu, keeping the typed text         |

Typing continues to filter the menu while it is open.

### Permission prompt

Shown when the agent asks to run a tool.

| Key                     | Action                         |
| ----------------------- | ------------------------------ |
| `↑` / `↓`, or `j` / `k` | Move the selection             |
| `Enter`                 | Confirm the selection          |
| `1` – `3`               | Select an option by its number |

## Mouse

| Target                         | Action                                                        |
| ------------------------------ | ----------------------------------------------------------- |
| Tool-call bullet or header row | Toggle the group, a diff, or a command                      |
| The `✻ Thought for X` line     | Expand or collapse the reasoning block                      |
| The `(time · tokens)` bracket  | While reasoning streams, show or hide the live reasoning      |
| Tool-call bullet               | Hovering highlights it                                        |
| Prompt box, chat area          | Wheel scroll, as described above                              |

## Slash commands

Typed into the prompt box and submitted with `Enter`.

| Command                | Effect                                                 |
| ---------------------- | ------------------------------------------------------ |
| `/provider`            | Switch provider                                        |
| `/model`               | Switch model                                           |
| `/efforts`             | Set reasoning effort                                   |
| `/api-key`             | Change the saved Nvidia or Exa API key                 |
| `/web-api-keys`        | Add or change the Exa key for web search               |
| `/rename-session`      | Rename this session                                    |
| `/mcp`                 | Manage external MCP servers (see below)                |
| `/background-process`  | List and manage background shell processes (see below) |
| `/bypass`              | Toggle shell permission bypass (see below)             |
| `/<skill-name> <args>` | Activate a skill, with optional arguments              |

### `/mcp`

Opens the MCP server menu: every configured server with its live status
(`connected · N tools`, `disconnected`, `failed`, or `not configured`). The
same command grammar as `babypanda mcp` works inline — `/mcp add <name> --
<command> [args...]`, `/mcp add <name> <url>`, `/mcp remove <name>
[--scope global|local]`, `/mcp connect <name>`, `/mcp disconnect <name>` — and
a bare `/mcp` (or `/mcp list`) opens the menu.

| Key       | Action                                       |
| --------- | -------------------------------------------- |
| `↑` / `↓` | Move the server selection                    |
| `Enter`   | Open the selected server's details and tools |
| `c`       | Connect or disconnect the selected server    |
| `x`       | Remove the selected server from its config   |
| `Esc`     | Back from the details, or close the menu     |

### `/background-process`

Opens the list of the session's running background shells: a header with the
count (`Background processes (2)`) and one row per process — its name when
the model gave it one (for example `dev-server` or `build`), its pid, and its
command, each truncated to fit. With nothing running it says "No
background processes running."

| Key                     | Action                |
| ----------------------- | --------------------- |
| `↑` / `↓`, or `j` / `k` | Move the selection    |
| `c`                     | Kill the selected one |
| `Esc`                   | Close the list        |

The list updates itself: after a kill the agent pushes the new list, so the
row disappears on its own.

While background processes are still running, `Ctrl+C` no longer exits at
once. It opens a confirmation that names the count and asks "Close them
before exiting?", with two options: **Close and exit**, which kills every
background shell and then exits, and **Exit anyway**, which exits immediately
and leaves them running.

| Key                     | Action                     |
| ----------------------- | -------------------------- |
| `↑` / `↓`, or `j` / `k` | Choose the option          |
| `Enter`                 | Confirm the selection      |
| `Esc`                   | Cancel and stay in the app |

With nothing running, `Ctrl+C` exits as before.

### `/bypass`

Toggles shell permission bypass: enter it to enable, enter it again to
disable.

While it is on, shell commands run without a permission prompt, for the main
agent and for every subagent, including ones spawned after it was enabled.
Turning it off restores the normal prompts.

A red `BYPASS MODE ON` badge stays in the top-right corner while it is on,
and disappears when it is off.

It stays on for the current session until you turn it off. It is held in
memory only and is not persisted across an agent/server restart;
reconnecting to the same live agent resynchronizes it.

`Always Allow` from a permission prompt is a separate grant and is not
revoked by turning `/bypass` off.

Bypass only skips the shell permission prompts; it does not make any
command safer.

## Known quirks

- While a permission prompt is pending, the permission menu and the prompt box
  are both listening, so arrow keys and `Enter` reach both. This predates the
  prompt box rewrite and is left unchanged.
- While the slash menu is open, `j`, `k` and the number keys reach both the
  menu and the prompt box, for the same reason.
