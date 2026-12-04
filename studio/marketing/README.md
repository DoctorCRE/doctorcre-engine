# Studio marketing

Run both jobs under the partner’s macOS login. Install the Engine’s Node dependencies with `npm ci`. Give the jobs an absolute path to a private Node environment file containing `ENGINE_ORIGIN`, `ENGINE_ACCESS_CLIENT_ID`, and `ENGINE_ACCESS_CLIENT_SECRET`. Add `SIGHTENGINE_USER` and `SIGHTENGINE_SECRET` when a plan uses external images.

## LinkedIn

Use a normal window in the partner’s signed-in Chrome. In that Chrome, enable **View → Developer → Allow JavaScript from Apple Events** and grant Chrome Automation to the job’s launcher. The collector opens one temporary tab in that window and reads the English-language feed and analytics pages there.

Replace the path placeholders in the [LinkedIn LaunchAgent](launchd/com.doctorcre.marketing-linkedin.plist) before installing it into the partner’s GUI launchd domain. macOS must use the America/Chicago system time zone for the 06:30 schedule. The job derives the Engine run date in America/Chicago, including across daylight saving changes.

## Weekly drafts

Install Python Playwright for local Chromium rendering and PyTorch, Transformers, SentencePiece, and safetensors for the local Desklib model. Point the plan at the Python interpreter, Chromium executable, and an already downloaded model snapshot. The model process loads its tokenizer and weights from that directory in offline mode. [Desklib model card](https://huggingface.co/desklib/ai-text-detector-v1.01) · [Playwright for Python](https://playwright.dev/python/docs/intro)

Give the [weekly LaunchAgent](launchd/com.doctorcre.marketing-weekly.plist) the current private weekly plan. The plan supplies the partner slug, Monday date, approved owner-scoped knowledge, and planned slots. Each slot names the social account, publication time, post format, and Campaign Book template when it uses one. Use the same post ID if the operator needs to re-run a planned slot. The Engine refuses a second post with that ID. The LaunchAgent template runs Mondays at 07:00 in the system time zone.

Choose the partner’s installed Doc Link driver in `doc.provider` and `doc.binary`. Supply the slot plan and the following local commands in the [runtime configuration](runtime.ts) as arrays containing an executable followed by any arguments. Each command reads one JSON value from standard input and writes one JSON value to standard output.

- `external_signals` receives an empty object and returns public findings with `title`, `notes`, and an HTTPS `url`.
- `visual_critic` receives temporary local media paths and content types. Configure an independent vision model with the approved Campaign Book rubric. Return its provider and a list of actionable findings.

For HTML templates, mark slide panels with `data-marketing-slide` and copy fields with `data-marketing-copy`. Existing Campaign Book templates can also use the `main` panel, its direct `section` children, and their headings and paragraphs. Put one draft copy field per line.

The weekly runtime uses external signals during drafting. Saving them as draft knowledge revisions requires an Engine intake contract. The integrated Engine currently provides the offline marketing knowledge loader for that write. [Marketing drawing](../../docs/marketing-engine/flows.md#mk-4-zero-chore-fuel-is-gathered) · [Offline loader](../../scripts/load-marketing-knowledge.ts)
