import type { ActionCall } from "nosedive-core";
import { id72e0dd078175489b43f9bb9b6a0acaa } from "./id72e0dd078175489b43f9bb9b6a0acaa.ts";

export async function i01a266ac9d1b716ca9f8d0e60c51d3a3(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ud72e0dd078175489b43f9bb9b6a0acaa": // handoff <text> --from <label>
			return id72e0dd078175489b43f9bb9b6a0acaa(call.args, call.ctx);
		default:
			throw new Error(`handoff has no impl for ${call.usage}`);
	}
}
