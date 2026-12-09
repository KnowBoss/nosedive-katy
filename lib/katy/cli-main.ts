// `node lib/katy/cli-main.ts <command> ['<json params>']`, run in a hero: one katy command without the nosedive command,
// its params as one JSON object (`{"session":"s1","harness":"codex"}`), its answer the same JSON line katy:<command> prints.
import { failure, runCommand } from "./commands.ts";
import { writerFromEnv } from "./guard.ts";

const [name = "", raw = "{}"] = process.argv.slice(2);
try {
	const params = JSON.parse(raw) as Record<string, unknown>;
	console.log(JSON.stringify(await runCommand(name, params, { cwd: process.cwd(), writer: writerFromEnv(process.env) })));
} catch (error) {
	console.log(JSON.stringify(failure(error)));
	process.exitCode = 1;
}
