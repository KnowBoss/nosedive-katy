import type { ActionCall } from "nosedive-core";
import { i44d8057f990f562eb156a2a4abc74341 } from "./i44d8057f990f562eb156a2a4abc74341.ts";

export async function i01a25325d2b97d9e9e4ee0b34df6b21f(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u44d8057f990f562eb156a2a4abc74341": // tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--images <names>] [--command <name>] [--instruction <text>] [--effort <name>]
			return i44d8057f990f562eb156a2a4abc74341(call.args, call.ctx);
		default:
			throw new Error(`tell has no impl for ${call.usage}`);
	}
}
