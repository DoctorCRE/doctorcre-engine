# Studio Lead Radar

The Studio captures new healthcare providers and lease events for the lead reservoir and checks reservoir email addresses. It sends everything to the Engine as the `lead_radar` job.

Set up the Studio as for [Territory Radar](../territory-radar/README.md): `npm ci` in the Engine checkout, the shared private Node environment file with `ENGINE_ORIGIN`, `ENGINE_ACCESS_CLIENT_ID` and `ENGINE_ACCESS_CLIENT_SECRET`, and the Studio clock on America/Chicago. Replace the path placeholders in the [weekly LaunchAgent](launchd/com.doctorcre.lead-radar-weekly.plist) and install it in the Studio login's GUI launchd domain. It runs Sunday at 20:30 Central.

Commands, run with the LaunchAgent's Node command and environment file:

- `studio/lead-radar/runtime.ts weekly` reads the newest CMS NPPES weekly file from `download.cms.gov`, keeps new providers in the Florida Panhandle and South Alabama, then checks pending reservoir emails.
- `studio/lead-radar/runtime.ts import-costar <file.csv>` imports a CoStar, Crexi or MLS lease-event export.
- `studio/lead-radar/runtime.ts verify-emails` checks up to 500 pending reservoir emails.

Each command prints the Engine receipts on standard output. The NPPES file is read in memory and never saved.

Email checks use local syntax, disposable-domain, role-address and DNS MX checks. To use a paid verifier instead, add `EMAIL_VERIFY_PROVIDER` (`millionverifier`, `neverbounce` or `zerobounce`) and `EMAIL_VERIFY_API_KEY` to the environment file.
