import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Serve the browser worker as a static module. A package URL in new URL(..., import.meta.url)
// makes Turbopack try to externalize this ESM worker as a Node require(). Keep the server's
// pdfjs-dist externalization: the upload reader needs it for its separate Node worker.
const require = createRequire(import.meta.url);
const { version } = require("pdfjs-dist/package.json");
const output = fileURLToPath(new URL("../public/pdfjs/", import.meta.url));
await mkdir(output, { recursive: true });
await copyFile(
  join(dirname(require.resolve("pdfjs-dist/package.json")), "build/pdf.worker.min.mjs"),
  join(output, `pdf.worker.${version}.min.mjs`),
);
