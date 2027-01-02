# Convene

**C3 Code** is independently maintained for Convene and based on T3 Code. Its default data directory is `~/.c3-code`. To bring over a previous T3 Code for Convene installation, see [Updating C3 Code](./updating.md). An explicit `T3CODE_HOME` selects your own data directory.

In **Settings → About**, install the `c3-code` command to run the bundled CLI from a terminal. The original `t3` command remains separate. Download the Convene installer from the platform's desktop client help page and keep the data directory when updating. Pair the desktop's primary environment with Convene to check the platform's release feed from **Settings → About**. Windows and macOS packages are previews.

Connecting Convene is optional. Local projects, providers and sessions remain available without it.

During first setup, the **Convene** step follows agent setup. You can skip it and connect later from **Settings → Convene**, beside **Connections**. The main sidebar shows the connection status for each environment and links to its settings. Enter the platform URL, then open or copy the pairing link. It prefills the code and preserves it through login. Confirm authorization in Convene; T3 checks automatically and completes the connection. You can also copy the code separately. Cancel to stop waiting, retry a failed check, or request a new code after expiration. Pairing and reconnecting do not restart the T3 server.

When your platform's address changes, choose **Change address** in **Settings → Convene**, edit or select the URL, then **Save**. This keeps the same platform client and project associations. A failed save leaves the existing address in use.

**Disconnect Convene** unpairs that environment and removes its platform associations and MCP configuration. It closes its platform access, while local projects and provider sessions remain available. Pairing again creates a new platform client and requires configuring its projects again.

If the platform is unavailable or no longer accepts the credential, choose **Unpair locally** to remove this environment's pairing and connect again. This does not revoke the client record or access on the previous platform. The CLI equivalent is `c3-code convene disconnect --local-only`; restart a running server afterward to close its existing connection.

Adding a folder, creating a project or starting a clone offers optional Convene configuration after the native project has been created. Closing the dialog or a platform failure keeps the native project. Reopen it from **Settings → choose the project → Project → Configure Convene**. Grouped repositories configure each native project and environment separately.

An **execution association** connects a native project to a Convene module. A project can associate several modules, and a module can associate projects on several clients. Select a project folder or reported Git worktree, then explicitly activate it. Each module has one active location across the owner's clients; activating another location moves that module's execution there. Association, selection, activation, deactivation and removal are separate operations.

Git subdirectory projects remain scoped to the same subdirectory in each worktree. Removed worktrees stay unavailable. A checkout recreated at the same path is a new location; it cannot take over existing native sessions. Refresh the configuration to report workspace changes immediately.

Project configuration has separate **Module bindings** and **Convene MCP** tabs. Bind modules for execution, or configure MCP without any binding. The module browser shows projects beside their modules and keeps selections from different projects together. MCP access and tools can be configured while disabled; switching tabs retains the draft. **Save and finish** saves MCP changes before closing; a failed save keeps the page open. **Set up later** keeps unsaved input for reopening.

**Project MCP** is independent of execution associations. New projects start disabled with an empty scope. Select modules from any accessible platform project, choose Read or Write, and configure repository, code graph and issue capabilities. **Confirm selection** in the module picker updates the local draft; **Save settings** saves it to Convene. Canceling the picker leaves the draft unchanged. Refresh, closing and reopening the dialog, and platform failures retain an unsaved draft on that device. An unchanged draft cannot be submitted.

Cached configuration remains readable while unavailable. Platform writes require a current configuration and a connected environment. There is no automatic offline write replay: reconnect, refresh and explicitly retry. The platform enforces saved MCP access, including permission reductions; configuration changes do not restart active provider processes.

In the composer, type `#` to find Convene issues alongside pull requests, `@` to find Markdown documents alongside local files, or `$Convene` to insert the platform guideline instruction. Convene candidates use only the current project's saved MCP scope and your current platform permissions. Select a result to insert its canonical reference; the agent reads it through MCP when needed. Resource bodies are not attached, and selecting a result does not enable MCP or grant access. References stay in the draft until you send or remove them.

Open an issue or comment's `convene://` link in a conversation to read it inside T3. Return to chat to keep your scroll position and draft. Reading uses that conversation's environment and the paired Convene user's current resource permissions. Older platform versions also require the resource module to be associated with the project. It remains available when the agent is stopped or Project MCP is disabled, while access changes take effect immediately. Links you copy retain their canonical `convene://` address; **Open in platform** uses the connected platform. This requires a platform version with client resource reading support.

Web and desktop clients can read Markdown documents and show their version number. With a platform that supports historical reads, open a document link with `?version_number=N` to read that version. Loading more content, refreshing the viewer, copying the link, and opening the document in Convene all keep the selected version. For a link without a version, opening or refreshing reads the current document, and loading more content continues the version you started reading. On older platforms, you may need to refresh if the document changes while you read.

Choose **Open editor** from a project, thread, workspace file, or the command palette. With no saved choice, it opens the environment’s browser editor and terminal in a separate tab. Use **Choose editor** to select VS Code or another available editor; your choice also applies to file actions and the editor shortcut. Previously saved editor choices are kept. The first use installs code-server on the environment; later tabs reuse its running editor. On mobile, the thread action opens your browser. Sign in through the same Convene entry you opened; LAN and public entries keep separate browser sessions. This requires file editing and terminal permissions, and does not depend on Project MCP or module associations.

Closing a tab leaves the editor running. Use **Stop** in the IDE page to stop the shared editor for that environment. Linux and macOS hosts are supported. Extension webviews require localhost or trusted HTTPS; an ordinary remote HTTP entry supports editing and the terminal, with webviews unavailable.

To reload MCP after changing its setup, or if a connection still fails after recovery,
use **Restart agent session** in the web or desktop command palette. Your next message
reopens the agent with the updated setup and keeps the conversation. Refreshing the
browser page does not restart the agent.

Convene execution currently supports native Codex and Claude providers. Other providers keep their upstream native functionality without a Convene execution support claim.
