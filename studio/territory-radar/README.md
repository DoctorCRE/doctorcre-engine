# Studio Territory Radar

The Studio collects public development signals for DoctorCRE and sends the weekly batch to the Engine.

Install the Engine checkout's dependencies with `npm ci`. Use the same private Node environment file as the Studio intake jobs. It supplies `ENGINE_ORIGIN`, `ENGINE_ACCESS_CLIENT_ID`, and `ENGINE_ACCESS_CLIENT_SECRET`. Install Poppler so `pdftotext` is available at `/opt/homebrew/bin/pdftotext`.

Set the Studio's macOS time zone to America/Chicago. Replace the path placeholders in the [weekly LaunchAgent](launchd/com.doctorcre.territory-radar-weekly.plist) and install it in the Studio login's GUI launchd domain. It runs Sunday at 20:00 Central. Use the LaunchAgent's Node command with `studio/territory-radar/runtime.ts weekly` to run it manually and check the Engine receipt on standard output.

The collector keeps RSS request validators under `~/Library/Application Support/DoctorCRE/Territory Radar/`. It removes temporary agenda PDFs after text extraction.
