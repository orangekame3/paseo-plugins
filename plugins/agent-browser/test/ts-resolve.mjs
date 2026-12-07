// Import first, then load modules under test with dynamic `import()` so the hook applies to them.
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
