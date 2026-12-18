import type { ActionCall } from "nosedive-core";
import { i43726ee25e35542b973579f2df716ba2 } from "./i43726ee25e35542b973579f2df716ba2.ts";
import { idf2eac6cf82a5d08ab40b1111b2bc4dd } from "./idf2eac6cf82a5d08ab40b1111b2bc4dd.ts";
import { if4641c6fc5e3503d8d00b5b5d76a7917 } from "./if4641c6fc5e3503d8d00b5b5d76a7917.ts";

export async function i01a25bf10f107c4b8d7bd5fdd5376c8e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u43726ee25e35542b973579f2df716ba2": // agent <name> --worktree <path> [--feat <id>] [--dive <id>] [--pr <url>]
			return i43726ee25e35542b973579f2df716ba2(call.args, call.ctx);
		case "uf4641c6fc5e3503d8d00b5b5d76a7917": // agent <name> --done
			return if4641c6fc5e3503d8d00b5b5d76a7917(call.args, call.ctx);
		case "udf2eac6cf82a5d08ab40b1111b2bc4dd": // agent <name> --waiting <what>
			return idf2eac6cf82a5d08ab40b1111b2bc4dd(call.args, call.ctx);
		default:
			throw new Error(`agent has no impl for ${call.usage}`);
	}
}
