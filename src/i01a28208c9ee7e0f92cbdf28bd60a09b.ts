import type { ActionCall } from "nosedive-core";
import { id7d2974d322b5fa680b5ddf32c52df0d } from "./id7d2974d322b5fa680b5ddf32c52df0d.ts";
import { i37ad44d5316755b887449457a0ba9ef9 } from "./i37ad44d5316755b887449457a0ba9ef9.ts";

export async function i01a28208c9ee7e0f92cbdf28bd60a09b(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ud7d2974d322b5fa680b5ddf32c52df0d": // park <session> <thread>
			return id7d2974d322b5fa680b5ddf32c52df0d(call.args, call.ctx);
		case "u37ad44d5316755b887449457a0ba9ef9": // park <thread> --pilot <user> [--device <id>] [--via <app>]
			return i37ad44d5316755b887449457a0ba9ef9(call.args, call.ctx);
		default:
			throw new Error(`park has no impl for ${call.usage}`);
	}
}
