import { loadConfig } from "../config.js";
import { createDatabase } from "../db/client.js";
import { runRetention } from "./retention.js";

// Run daily from cron / a Kubernetes CronJob / your platform's scheduler.
const cfg = loadConfig();
const database = createDatabase(cfg.DATABASE_URL);
await database.migrate();
console.log(await runRetention(database.db));
await database.close();
