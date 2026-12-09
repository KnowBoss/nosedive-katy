import type { ActionCall } from "nosedive-core";
import { i27a614706ca2511b82754911a13c64da } from "./i27a614706ca2511b82754911a13c64da.ts";

export async function i01a25325d2b97d9e9e4ee0b34df6b21f(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u27a614706ca2511b82754911a13c64da": // tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--images <names>] [--command <name>] [--instruction <text>]
			return i27a614706ca2511b82754911a13c64da(call.args, call.ctx);
		default:
			throw new Error(`tell has no impl for ${call.usage}`);
	}
}
