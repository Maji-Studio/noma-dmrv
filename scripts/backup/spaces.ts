import { BackupError, runSpaces } from "./spaces-commands";

runSpaces(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof BackupError) {
    console.error(error.message);
  } else {
    // Name and HTTP status only: SDK messages can echo request details.
    const name = error instanceof Error ? error.name : "UnknownError";
    const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    console.error(`Spaces operation failed: ${name}${status ? ` (HTTP ${status})` : ""}`);
  }
  process.exitCode = 1;
});
