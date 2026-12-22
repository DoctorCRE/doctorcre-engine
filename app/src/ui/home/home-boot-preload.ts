import { privateSession } from "../js/private-session.ts";
import { startHomeBoot } from "./home-boot.ts";

// Home loads this ahead of its page scripts, so the boot read runs while they download; the shared session hands each answer to Home's first reads.
const session = privateSession();
const bootRead = session && startHomeBoot(location, document, session.fetch);
if (bootRead) session.preload(bootRead);
