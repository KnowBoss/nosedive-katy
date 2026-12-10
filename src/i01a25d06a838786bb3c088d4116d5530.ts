import type { ActionCall } from "nosedive-core";
import { if50428cf5e2c5ff08279b08e26911fd6 } from "./if50428cf5e2c5ff08279b08e26911fd6.ts";
import { i5e8c1e5ef15d5967b93bf8a7d7368840 } from "./i5e8c1e5ef15d5967b93bf8a7d7368840.ts";

export async function i01a25d06a838786bb3c088d4116d5530(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uf50428cf5e2c5ff08279b08e26911fd6": // presence
			return if50428cf5e2c5ff08279b08e26911fd6(call.args, call.ctx);
		case "u5e8c1e5ef15d5967b93bf8a7d7368840": // presence <presence> [--pilot <user>] [--device <id>] [--via <app>]
			return i5e8c1e5ef15d5967b93bf8a7d7368840(call.args, call.ctx);
		default:
			throw new Error(`presence has no impl for ${call.usage}`);
	}
}
