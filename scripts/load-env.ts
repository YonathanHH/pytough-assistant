import fs from "node:fs";
import path from "node:path";

/**
 * Loads `.env` / `.env.local` for the CLI scripts.
 *
 * Next.js does this for the web app already; the standalone `tsx` scripts do not get it,
 * and `--env-file` is not available on every supported Node version. Twenty lines here
 * beats a dependency. Real environment variables always win over the file.
 */

const FILES = [".env.local", ".env"];

for (const file of FILES) {
  const filePath = path.resolve(process.cwd(), file);
  if (!fs.existsSync(filePath)) continue;

  for (const rawLine of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const eq = line.indexOf("=");
    if (eq === -1) continue;

    const key = line.slice(0, eq).trim();
    if (!key || key in process.env) continue;

    let value = line.slice(eq + 1).trim();
    // Strip one matching pair of surrounding quotes.
    if (value.length >= 2 && (value.startsWith('"') || value.startsWith("'"))) {
      const quote = value[0]!;
      if (value.endsWith(quote)) value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
