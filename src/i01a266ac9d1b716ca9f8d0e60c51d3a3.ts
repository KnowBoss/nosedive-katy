import type { ActionCall } from "nosedive-core";
import { id72e0dd078175489b43f9bb9b6a0acaa } from "./id72e0dd078175489b43f9bb9b6a0acaa.ts";
import { ied0b781661d65f7f8313f99a524a68e3 } from "./ied0b781661d65f7f8313f99a524a68e3.ts";

export async function i01a266ac9d1b716ca9f8d0e60c51d3a3(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ud72e0dd078175489b43f9bb9b6a0acaa": // handoff <text> --from <label>
			return id72e0dd078175489b43f9bb9b6a0acaa(call.args, call.ctx);
		case "ued0b781661d65f7f8313f99a524a68e3": // handoff --text-file <path> --from <label>
			return ied0b781661d65f7f8313f99a524a68e3(call.args, call.ctx);
		default:
			throw new Error(`handoff has no impl for ${call.usage}`);
	}
}
