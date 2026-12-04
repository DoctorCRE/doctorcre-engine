import { mountScrollMotion } from "../ui/scroll-motion.ts";
import { mountDocumentUploads } from "./documents.ts";
import { mountMessageComposer } from "./messages.ts";

mountDocumentUploads();
mountMessageComposer();
mountScrollMotion();
