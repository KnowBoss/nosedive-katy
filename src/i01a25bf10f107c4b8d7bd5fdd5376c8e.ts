import type { ActionCall } from "nosedive-core";
import { i821e0f4b22525ea0866c1d059d7c63f7 } from "./i821e0f4b22525ea0866c1d059d7c63f7.ts";
import { if4641c6fc5e3503d8d00b5b5d76a7917 } from "./if4641c6fc5e3503d8d00b5b5d76a7917.ts";

export async function i01a25bf10f107c4b8d7bd5fdd5376c8e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u821e0f4b22525ea0866c1d059d7c63f7": // agent <name> --worktree <path> [--feat <id>] [--dive <id>]
			return i821e0f4b22525ea0866c1d059d7c63f7(call.args, call.ctx);
		case "uf4641c6fc5e3503d8d00b5b5d76a7917": // agent <name> --done
			return if4641c6fc5e3503d8d00b5b5d76a7917(call.args, call.ctx);
		default:
			throw new Error(`agent has no impl for ${call.usage}`);
	}
}
