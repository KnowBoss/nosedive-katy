import type { ActionCall } from "nosedive-core";
import { i914066a2d2f4531392adb0db73e6e7a6 } from "./i914066a2d2f4531392adb0db73e6e7a6.ts";

export async function i01a25cba341d78abb430d81ae0c2a96d(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u914066a2d2f4531392adb0db73e6e7a6": // signoff <digest>
			return i914066a2d2f4531392adb0db73e6e7a6(call.args, call.ctx);
		default:
			throw new Error(`signoff has no impl for ${call.usage}`);
	}
}
