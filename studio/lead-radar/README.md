# Studio Lead Radar

Lead Radar sends capture and email-check results to the Engine as the `lead_radar` job.

## Schedule

Set up the Studio as for [Territory Radar](../territory-radar/README.md). Run `npm ci` in the Engine checkout. Set the Studio time zone to `America/Chicago` and use its private Node environment file with `ENGINE_ORIGIN`, `ENGINE_ACCESS_CLIENT_ID` and `ENGINE_ACCESS_CLIENT_SECRET`.

- The [weekly LaunchAgent](launchd/com.doctorcre.lead-radar-weekly.plist) runs Sunday at 20:30 Central. It captures NPPES providers, checks for new PECOS releases and checks pending reservoir email addresses.
- The [daily LaunchAgent](launchd/com.doctorcre.lead-radar-daily.plist) runs Monday through Saturday at 07:00 Central. It collects Sunbiz filings, checks practice websites, verifies pending email addresses and, on weekdays, drafts each partner's outreach batch for one-tap approval on Home. `LEAD_OUTREACH_PARTNERS` lists the partner slugs to draft for, separated by commas, and defaults to `joe`.

Add `SUNBIZ_SFTP_USER`, `SUNBIZ_SFTP_PASSWORD` and `SUNBIZ_SFTP_HOST_KEY` to the private environment file. Obtain the account from the [Florida Division of Corporations](https://dos.fl.gov/sunbiz/other-services/data-downloads/) and verify the server's SHA-256 fingerprint through a trusted source before pinning it in `SHA256:…` format. The morning run reads completed filing days, including the date of the last successful morning run. A failed run names its cause in Job Health: `sunbiz_credentials_missing`, `sunbiz_host_key_mismatch`, `sunbiz_login_failed`, or `sunbiz_sftp_refused` when the server accepts the login and then refuses the SFTP session. The other morning jobs still run.

To upgrade enrolled addresses with a paid check, add `EMAIL_VERIFY_PROVIDER` (`millionverifier`, `neverbounce` or `zerobounce`) and `EMAIL_VERIFY_API_KEY`. Reservoir and practice website addresses use local syntax, role, disposable-domain and MX checks.

Render the two plists with absolute paths for `NODE`, `INTAKE_ENV`, `ENGINE_CHECKOUT` and `LOG_DIR`. Run `plutil -lint` on the rendered files, install them in `~/Library/LaunchAgents` and bootstrap them in the Studio login's GUI domain. Use `launchctl print "gui/$(id -u)/com.doctorcre.lead-radar-daily"` to verify the daily service. Its log receives Engine receipts and skipped-candidate reasons.

## Imports and manual checks

Run these commands with the same Node executable and environment file.

- `studio/lead-radar/runtime.ts import-costar <file.csv>` imports a CoStar, Crexi or MLS lease-event export.
- `studio/lead-radar/runtime.ts import-fl-doh <file>` imports a Florida MQA licensure CSV or TSV and prints the read, kept and skipped counts. Use the CLI for files above the Leads → Sources upload limit of 8 MiB.
- `studio/lead-radar/runtime.ts verify-emails` checks up to 500 pending reservoir email addresses locally.

For a second outreach sender, follow [Second partner mailbox](../mail/README.md#second-partner-mailbox).
