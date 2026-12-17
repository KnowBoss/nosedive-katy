import type { ActionCall } from "nosedive-core";
import { id6625cbaafb3517d9dc616ba01ef9a25 } from "./id6625cbaafb3517d9dc616ba01ef9a25.ts";
import { idf10a3c580935fad9c4c2cbd1f473d8e } from "./idf10a3c580935fad9c4c2cbd1f473d8e.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ud6625cbaafb3517d9dc616ba01ef9a25": // ask <session> <question> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>] [--feat <id>]
			return id6625cbaafb3517d9dc616ba01ef9a25(call.args, call.ctx);
		case "udf10a3c580935fad9c4c2cbd1f473d8e": // ask <session> --text-file <path> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>] [--feat <id>]
			return idf10a3c580935fad9c4c2cbd1f473d8e(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
