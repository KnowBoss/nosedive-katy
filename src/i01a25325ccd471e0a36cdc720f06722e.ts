import type { ActionCall } from "nosedive-core";
import { if68411127c975d7481575150bf483cf7 } from "./if68411127c975d7481575150bf483cf7.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uf68411127c975d7481575150bf483cf7": // ask <session> <question> <options>... [--thread <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>]
			return if68411127c975d7481575150bf483cf7(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
