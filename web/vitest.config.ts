import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Only the "@/" alias tsconfig already declares — vitest's defaults cover the
// rest, and src/lib is plain TypeScript with no JSX or Next runtime in it.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
});
