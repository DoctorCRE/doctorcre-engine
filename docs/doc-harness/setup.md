# Set up Doc for a partner

The shared template is the Doc instructions, tool definitions, made-up test fixtures, drivers, installer and LaunchAgent in the engine checkout. In chat, the Mac and backup read approved playbooks and guidance through the engine tools. Setup copies no knowledge to the Mac. [Playbook reads](playbooks.md#read-approved-playbooks-and-guidance) Each partner supplies their account, Mac login, supported CLI installations and personal plan sign-ins. Each link owns one revocable engine credential. Each partner has their own model choices, personal preferences and standing grants. Team preferences are shared through the engine. [Decision 195 and decision 217](../decisions.md) · [Memory](memory.md)

## Use the same command on each Mac

1. Start on Joe's Studio in Joe's normal login. Prepare the engine checkout with Node 26 and `npm ci`. Install supported CLIs and sign in through each desired CLI with the partner's own plan and usage credits off. The business approves automated use under each provider's terms before enabling the driver.
2. In the prepared checkout, set `DOC_ENGINE_ORIGIN` to the intended HTTPS origin. For Claude Code, run `bash scripts/install-doc-link.sh "$DOC_ENGINE_ORIGIN"`. For Codex-only setup, set `DOC_CODEX_BIN` to the absolute path to the Codex CLI and run `bash scripts/install-doc-link.sh --codex "$DOC_CODEX_BIN" "$DOC_ENGINE_ORIGIN"`. The installer checks installed CLI support and sign-in, and verifies the existing link for that same origin. On a fresh Mac, issue a credential in Settings and enter it at the hidden prompt. The engine shows it once and stores its hash. Replacing it revokes the previous credential. Avoid printing it or putting it in shell arguments. [Q10](questions.md#q10-codex-only-setup)
3. Setup writes owner-only `~/Library/Application Support/DoctorCRE Doc/link.json` at mode `0600`. It records the engine origin, credential, and supported backend paths and starts or reloads the existing LaunchAgent. When reloading, setup waits for macOS to remove the old job before replacing the files. The runner reports each detected supported provider and its readiness. Rerun the appropriate command to register another CLI or update local paths. Reuse the same verified credential when the origin and link match. A rejected link needs a fresh credential. A CLI's plan and sign-in stay in that CLI.
4. Open Ask Doc and check the available providers. On a Codex-only Mac with no saved choice, select and save Codex as first choice before sending the first question. Setup registers Codex without asking for a Claude Code install or sign-in. Send a made-up deal question and open its exact source. Repeat under Dell's login on Dell's Mac, using Dell's link and plan. Provision a future member's DoctorCRE account and record access first, then use the same steps with that member's Mac, account and plans. [Connect a Mac](../new-database.md#connect-a-mac-to-doc)

To select a local synced folder, put `--local-folder "$DOC_LOCAL_FOLDER"` before the existing setup arguments. Set `DOC_LOCAL_FOLDER` to the absolute path of an existing writable folder on that Mac. To clear the selection, use `--clear-local-folder` before the existing arguments. Settings shows that link's selected path and the last reported folder status. The macOS Command Line Tools provide the compiler for the local writer. Doc Link builds the helper in its private filing journal.

## Refresh Doc link

When Settings shows **Doc link update needed**, run this from the current DoctorCRE Engine checkout on the linked Mac, with the Node version and dependencies from setup.

```sh
bash scripts/install-doc-link.sh --refresh
```

Refresh verifies the saved credential and reloads the existing LaunchAgent from this checkout with the saved configuration. If the credential was revoked, use the setup instructions above to link the Mac again. Choose **Refresh Doc status** in Settings to see the new version after the Mac reports in.

Prompt boundary 9 moves published definitions into the turn. Doc link still uses protocol 8. Refresh each linked Mac after the Engine rollout. A link on boundary 6, 7 or 8 can still answer from fresh history. It cannot resume a native session with the old instructions. The partner's saved chat stays available.

The Settings status comes from the Mac's most recent report. It includes the version, Claude Code and Codex chat readiness, and the synced folder projection when available. The Engine retains the last reported version while the Mac is disconnected. Apply [the protocol version migration](../../schema/add-doc-link-protocol-version.sql) before deploying the Engine that reads it.

## Mac chat sessions

Interactive Ask Doc chat runs un-sandboxed from the partner's home directory with the same normal Claude Code or Codex access the partner already has on their Mac (built-in file, search, and shell tools, local and OneDrive files, and configured Mac MCP servers) alongside DoctorCRE's Engine MCP servers (`doc` and optional `open-diagram`). Claude Code runs with `--permission-mode bypassPermissions` and merges `--mcp-config` without `--strict-mcp-config`. Codex runs with the partner's normal `CODEX_HOME` (or `~/.codex`), `danger-full-access` sandbox, and `approvalPolicy: "never"`, attaching `mcp_servers.doc` (and optional `mcp_servers.open-diagram`). Interactive chat stays ready even when unattended mail isolation is unavailable.

Claude Code starts a reusable chat with a fresh session UUID and records the session ID reported by the CLI. Codex uses the app-server's thread start, resume, and fork requests from the partner's home directory and gets the originating thread ID before sending the turn. Both adapters load the current claim's Engine MCP configuration and wait for the Engine to acknowledge prompt release. A failed native startup can retry once with fresh history when the Engine authorizes it under the original claim and deadline. Second opinions and file-bearing questions use ephemeral sessions. A second opinion gets an informational role and a read-only set of DoctorCRE tools. Doc link omits its diagram output and local filing tools for that request. Interactive CLI permissions on the Mac remain unchanged, so the Engine cannot enforce read-only access for unrelated personal tools.

Unattended background inbound mail ([Q2](questions.md#q2-unattended-mail)) and background `lead_child` jobs stay strictly tool-less and isolated (`cwd: "/"`, `--tools ""`, `--strict-mcp-config`, `--permission-mode dontAsk`, `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` for Claude; dedicated isolated Codex home, `--strict-config`, `--ignore-user-config`, `--ignore-rules`, `read-only` sandbox, verified model catalog, and `mcp_servers={}` for Codex). For unattended Codex mail, create a private dedicated directory, set `CODEX_HOME` to its absolute path, sign in there with `codex login`, and keep it free of `config.toml`, `rules`, `AGENTS.md`, and `AGENTS.override.md`. Managed policy, a missing or altered Codex catalog, or a missing/unsafe dedicated Codex home pauses unattended mail and `lead_child` jobs without pausing interactive chat.

## Optional diagram tools

To let Doc draw diagrams on a Mac, install open-diagram as a uv or pipx tool so its command is at `~/.local/bin/open-diagram`. PNG output also needs Google Chrome in `/Applications`; without it Doc still gets the SVG. Setup needs no rerun. Doc link checks for the command on each chat claim and never reports a missing one as a readiness problem. [Local diagram tools](tools.md#local-diagram-tools)

## Ask Doc picker

After [#1508](https://github.com/DoctorCRE/doctorcre-engine/pull/1508), the link checks CLI sign-in in chat mode and in mail mode without a model prompt and lists models from the CLI. Each reports ready or unavailable with a plain reason, and real runs report connection failures and plan limits. The engine uses the relevant result for claims and backup. The picker adds a catalog with model and effort choices, and uses chat readiness to show available chat providers.

The Mac log identifies a failed plan check and includes process or protocol codes when available. An idle retry sends an updated reason to the engine when the cause changes. If Codex takes more than five seconds to respond to the settings check, Doc reports a timeout. A malformed settings reply ends the check immediately.

Save a first provider and an optional distinct second provider in Ask Doc. Each can use a reported model and effort or the CLI defaults. With no saved row, the first choice is Claude Code. A Codex-only Mac prompts the partner to save Codex before the first question. A new choice applies to the next claim. Changing the chat choice among registered providers uses the existing link and credential. The returned turn has an explicit null answering provider until an answer is saved, then names the actual provider that answered. Mail uses the configured Mac backend. [Decision 218](../decisions.md) · [#1507](https://github.com/DoctorCRE/doctorcre-engine/issues/1507) · [F5](flows.md#f5-mac-waiting-and-provider-fallback)

For chat, configure the base CLI without its own restrictions or permission prompts once the driver can pass approval decisions through Doc before dispatch. Set up an approved driver the same way for a later provider. Verify its passive status, model selection, Doc approval path and tool-less mail. [F6](flows.md#f6-approve-an-action) · [Q1](questions.md#q1-standing-grant-scope) · [Q2](questions.md#q2-unattended-mail)
