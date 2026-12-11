import type { ActionCall } from "nosedive-core";
import { i6af5294f73465206aacb9de000fb6b7f } from "./i6af5294f73465206aacb9de000fb6b7f.ts";

export async function i01a266914d9e74049d9368371b2f92a9(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u6af5294f73465206aacb9de000fb6b7f": // brain <brain>
			return i6af5294f73465206aacb9de000fb6b7f(call.args, call.ctx);
		default:
			throw new Error(`brain has no impl for ${call.usage}`);
	}
}
