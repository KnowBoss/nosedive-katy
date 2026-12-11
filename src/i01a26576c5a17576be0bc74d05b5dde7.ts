import type { ActionCall } from "nosedive-core";
import { i911d0713e43951528540694d3f6859bf } from "./i911d0713e43951528540694d3f6859bf.ts";

export async function i01a26576c5a17576be0bc74d05b5dde7(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u911d0713e43951528540694d3f6859bf": // inbox <session> [--timeout <seconds>] [--max-wait <seconds>] [--fields <names>] [--format json|text] [--no-ack]
			return i911d0713e43951528540694d3f6859bf(call.args, call.ctx);
		default:
			throw new Error(`inbox has no impl for ${call.usage}`);
	}
}
