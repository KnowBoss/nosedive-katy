import type { ActionCall } from "nosedive-core";
import { i6af5294f73465206aacb9de000fb6b7f } from "./i6af5294f73465206aacb9de000fb6b7f.ts";
import { ie03c3eac7fb8506ea19f65f4c1f2e063 } from "./ie03c3eac7fb8506ea19f65f4c1f2e063.ts";
import { ic8ddbc102a5a592aa544be9fc7a651d2 } from "./ic8ddbc102a5a592aa544be9fc7a651d2.ts";

export async function i01a266914d9e74049d9368371b2f92a9(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u6af5294f73465206aacb9de000fb6b7f": // brain <brain>
			return i6af5294f73465206aacb9de000fb6b7f(call.args, call.ctx);
		case "ue03c3eac7fb8506ea19f65f4c1f2e063": // brain --archive
			return ie03c3eac7fb8506ea19f65f4c1f2e063(call.args, call.ctx);
		case "uc8ddbc102a5a592aa544be9fc7a651d2": // brain --list
			return ic8ddbc102a5a592aa544be9fc7a651d2(call.args, call.ctx);
		default:
			throw new Error(`brain has no impl for ${call.usage}`);
	}
}
