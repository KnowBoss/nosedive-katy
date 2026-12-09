import type { ActionCall } from "nosedive-core";
import { i88d05233063151f6884f5be06d543c1f } from "./i88d05233063151f6884f5be06d543c1f.ts";
import { i2403af5273575098bbd96fab8386ab2f } from "./i2403af5273575098bbd96fab8386ab2f.ts";

export async function i01a25c6ae2607ef484b71416bfb57b79(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u88d05233063151f6884f5be06d543c1f": // thread-assign <session> <message> --thread <thread>
			return i88d05233063151f6884f5be06d543c1f(call.args, call.ctx);
		case "u2403af5273575098bbd96fab8386ab2f": // thread-assign <session> <message> --new --title <title> [--feat <feat>]
			return i2403af5273575098bbd96fab8386ab2f(call.args, call.ctx);
		default:
			throw new Error(`thread-assign has no impl for ${call.usage}`);
	}
}
