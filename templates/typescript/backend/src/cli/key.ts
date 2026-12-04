// `make key` (`bun run key`): print a fresh access key. Paste it into APP_ACCESS_KEY in
// backend/.env and restart the API: every browser session ends, and scripts need the new key.
import { randomBytes } from "node:crypto";

console.log(randomBytes(32).toString("base64url"));
