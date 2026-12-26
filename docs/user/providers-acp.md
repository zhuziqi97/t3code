# ACP providers

T3 Code can run any coding agent from the official [ACP Registry](https://agentclientprotocol.com/get-started/registry) or any local ACP-compatible command. Enable built-in providers such as Codex, Claude, Grok Build, OpenCode, Pi, GitHub Copilot, and Antigravity directly in **Settings → Providers**.

T3 Code negotiates ACP v2 preview when supported and falls back to ACP v1 automatically. For `claude-agent-acp`, set `CLAUDE_AGENT_ACP_EXPERIMENTAL_V2=0` in the instance's environment overrides if you need ACP v1.

## Add an agent

- **From the ACP Registry**: Open **Settings → Providers → Add provider**, search under **More agents** for an agent compatible with your server, click **Choose**, then **Add provider**. T3 Code then opens its settings, where you sign in. Registry agents are third-party code—review an agent's source and license before adding it. On mobile, choose **Add provider → ACP Registry**; the agent is downloaded onto each environment you chose when you add it.
- **Local ACP command**: Choose **Add provider → Set up manually → Run a local command**, then enter the command, its literal arguments (one per row—no shell expansion; e.g., `dsh` with `--profile` and `acp`), and a display name. On mobile, choose **Add provider → Enter manually** and set **Agent source** to **Local command**.

## Installation and updates

Registry agents run on your T3 Code server (including when accessed remotely) and install under `<t3-home>/tools/<agent-id>/<version>/` with SHA-256 verification when provided. Agents that need npm or uv still appear in search when that tool is missing. Install it on the environment before preparing the agent. Set **Executable override** to use your own local binary instead.

## Update an agent

Open the agent in **Settings → Providers** on web or desktop and select **Check and update agent**.
On mobile, use the provider list in the environment's settings. Updates run on that environment and
require provider management permission. New sessions use the updated installation; active sessions
keep their current process. Local commands and **Executable override** are updated with their own installer.
Updates keep the instance's distribution preference.

Automatic provider update checks refresh the Registry directory without upgrading installed agents.
You can still check and update manually when those checks are off. If installation succeeds but
refreshing status fails, retrying status refresh keeps the completed installation.

## Signing in

Open the agent's account section in **Settings → Providers** on web or desktop. Choose
**Sign in** and, if the agent offers several methods, select one. For an installed, configured
provider, mobile also offers **Settings → Providers**.

Browser sign-in shows the agent's URL and waits for you to open or copy it before telling the
agent to proceed. The page opens on your device, while the agent runs on the environment.
Terminal methods run in an in-app terminal on that environment. On mobile, send responses
through the terminal response field. T3 Code reconnects after terminal login and waits for the
agent to confirm sign-in before reporting success. You can cancel or retry an expired attempt.

Browser and terminal sign-in leave credentials in the agent's own store. Agents that use API keys
through environment variables still take those keys in the instance's environment settings.
A configured environment or agent home applies to both sign-in and chat.

If the agent advertises logout, choose **Sign out**. Changing a shared agent login stops running
threads for instances of that same agent on the environment. Thread history and workspace files
are kept. ACP does not describe account isolation, so adding another instance does not guarantee
a separate account; use the agent's own configuration to isolate accounts when supported.

If an agent cannot complete its advertised flow remotely, its CLI remains available on the
server. For example, Codex supports `codex login --device-auth`, and Grok Build supports
`grok login --device-auth`.

## Models and options

The model picker lists the models the agent reports. If the agent reports none, or hides some, add
your own model IDs under **Custom models** in the instance settings.

Other settings the agent offers, such as reasoning effort or approval mode, appear in the
composer's model picker, beside the model list, like they do for built-in providers. Models and options that change while an agent
is running update the picker without waiting for another provider probe.

Select an ACP model in **Settings → Threads → Text generation model** to generate titles, commit messages, and PR descriptions.

## Commands and skills

Slash commands the agent provides appear under **Provider** in the `/` menu while a session is
running. Commands the agent names with a `$` prefix appear in T3 Code's `$` skill menu instead.

## Native sessions

When an agent advertises ACP session listing and import support, expand its provider card,
choose a project, and select **List sessions**. Importing one creates a deterministic T3 thread
backed by that native session. Importing the same agent session again returns the existing thread,
including when another client performs the import.

The thread keeps the native session's title and last-update value as provider metadata without
overwriting a title you set in T3 Code. Agents that report ACP context usage drive the thread details
context window and cumulative cost metadata. See
[commands and skills](./composer.md#commands-and-skills) to show it on web and desktop.
Text resources and links render as assistant output;
binary resources, images, and audio that T3 Code cannot render yet appear as explicit placeholders
instead of disappearing.

## Permissions and terminals

Registry agents enforce their own sandbox and approval rules (switchable via their mode picker in model options). When an agent asks for approval, T3 Code answers according to the thread's [permission mode](./permission-modes.md):

- **Supervised**: Shows approval requests in chat.
- **Auto-accept edits**: Auto-approves edits inside the thread's folders; asks for everything else.
- **Auto** and **Full access**: Approves automatically.

File reads and searches never wait for approval. Devin runs commands in T3 Code terminals; other agents run their own terminals and report output/exit status.

## Token usage

T3 Code records per-turn token usage from any ACP agent that returns standard `PromptResponse.usage` counters (leaving turns as unavailable when an agent omits `usage`). Older agents that report cumulative session totals instead of per-turn counters can inflate recorded turn totals until fixed upstream.

## Checkpoints

Checkpoint rollback restores workspace files as usual. Because ACP agents cannot rewind their own conversation, the next turn starts a fresh session with the kept conversation history.
