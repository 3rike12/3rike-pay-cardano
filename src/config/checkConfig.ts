import { readFileConfig, fileConfigPath, ConfigError } from "./fileConfig";

// `npm run config:check`, and the Docker build and start-up run this: exit 1 with every problem listed, or 0.
try {
  const values = readFileConfig();
  console.log(values ? `${fileConfigPath()}: ok (${Object.keys(values).length} settings)` : `${fileConfigPath()}: not found, using defaults`);
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
}
