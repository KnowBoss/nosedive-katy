import type { ActionCall } from "nosedive-core";
import { i5f8043ba515a5d0e8e064d971e8c3831 } from "./i5f8043ba515a5d0e8e064d971e8c3831.ts";

export async function i01a266e1e59d7e46b72c772838c44260(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u5f8043ba515a5d0e8e064d971e8c3831": // thread-feat <session> <thread> <feat>
			return i5f8043ba515a5d0e8e064d971e8c3831(call.args, call.ctx);
		default:
			throw new Error(`thread-feat has no impl for ${call.usage}`);
	}
}
