import type { ActionCall } from "nosedive-core";
import { ie123834d6b245c599a3bb20c2f521bb9 } from "./ie123834d6b245c599a3bb20c2f521bb9.ts";
import { i023eca2a05cf50d9b7b342e8b7e468d2 } from "./i023eca2a05cf50d9b7b342e8b7e468d2.ts";

export async function i01a25bffe80c79dab66418c5312299f9(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ue123834d6b245c599a3bb20c2f521bb9": // retag <session> <thread> <effort>
			return ie123834d6b245c599a3bb20c2f521bb9(call.args, call.ctx);
		case "u023eca2a05cf50d9b7b342e8b7e468d2": // retag <session> <thread> --feat <feat>
			return i023eca2a05cf50d9b7b342e8b7e468d2(call.args, call.ctx);
		default:
			throw new Error(`retag has no impl for ${call.usage}`);
	}
}
