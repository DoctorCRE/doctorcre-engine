# DoctorCRE

Read [the system](docs/system.md) first and the [screen brief](docs/screens/) for screen work. Report open design decisions. Update any doc the PR makes inaccurate.

## Public repository

Code, issues, PRs, commits and CI logs are public. Keep real client, contact, deal, address, email, phone and secret data out. Use made-up fixtures and refer to real records by ID only. Before publishing an import, remove live captures and run the private name and secret scans on the source being published.

## Delivery

- Start from a GitHub issue, for chat requests too. Title the outcome in plain words. Omit IDs, filenames and jargon.
- Name the branch `<issue>-<short-name>` and put `Closes #<issue>` in its one PR. Run `npm run check` before pushing. Restore main's check first if it fails. Fix failures inside the batch before review.
- After independent review, the coordinator enables auto-merge pinned to the reviewed head. The merge queue waits for green. Never push to main or bypass the ruleset. Verify the deployed result and record the check in the PR.
- Split large work into a parent and sub-issues with one PR per sub-issue. A screen batch collects the remaining approved units for one screen. A project batch collects the approved slices of an owner-approved drawing. Use one worker, branch and PR per batch. Plan for one review and one fix round. Get the owner's go-ahead before enabling batch auto-merge.
- Stay within the issue. File other work separately and keep going. Keep PRs lean and report size excluding generated files and lockfiles.

## Implementation

Prefer an existing GitHub, Cloudflare, Neon or T3 Code feature, then a maintained package via its documented entry point, then a small script for repeated work, then model judgment. When adding a dependency or script, say which platform and package options you checked.

Add no process machinery, such as hooks, gates, CI jobs, workflows, bots, rule files, registries, receipts, proofs or tests of checks. Changes to `AGENTS.md`, `CLAUDE.md`, `.github/` or package scripts require an issue requesting that change from the owner. Follow CODEOWNERS and ordinary review and merge rules.

Enforce mechanical and recurring rules in existing types, lints, constraints or tests. Keep schema, wire shapes and code behavior in their executable sources.

Use small functions, precise types, [brokerage vocabulary](docs/glossary.md) and comments only for hidden reasons. Delete before adding. Test each behavior change with a failing case and keep tests hermetic, with no network, live data, sleeps or order dependence. Fix flaky tests that day. Keep the Engine check under three minutes. Put business invariants in database constraints and lasting decisions in [the decision log](docs/decisions.md).

## Roles and skills

Start builds in upstream pstack poteto-mode. Use installed skills without copying or wrapping them. This file wins conflicts.

Claude coordinates issues, briefs, decisions and independent review. It assigns one T3 `delegate_task` worktree per issue. Check model availability. Build with Codex gpt-6.2-sol or Claude Opus 5.5. Use Codex gpt-6.1-terra for routine wording, docs or small App fixes. Use high reasoning. An independent session reviews correctness and quality. Another model family is welcome. The builder fixes findings. The owner does not review code.

## CARR replacement

Use the local code-only Graphify maps and CARR source to learn behavior. Write it fresh. Verify records, counts, values and saves on the real screen against a production copy.
