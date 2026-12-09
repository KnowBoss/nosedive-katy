import type { ActionCall } from "nosedive-core";
import { i99034c43a01259209e90cd0e960d8b62 } from "./i99034c43a01259209e90cd0e960d8b62.ts";
import { i4b6fd1a099e95a01bc8ec5f378f62a6f } from "./i4b6fd1a099e95a01bc8ec5f378f62a6f.ts";
import { i0ab309f26cd2582abcdf193068c4d50d } from "./i0ab309f26cd2582abcdf193068c4d50d.ts";
import { i5654e2a8d14959f7a4a9a5ea19150cdf } from "./i5654e2a8d14959f7a4a9a5ea19150cdf.ts";
import { i29b4f47516465479b69a5e827fe3249c } from "./i29b4f47516465479b69a5e827fe3249c.ts";
import { i8403b1577b9759d08b6090986e653347 } from "./i8403b1577b9759d08b6090986e653347.ts";

export async function i01a25c056dbf7777986adb86da4c5a1e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u99034c43a01259209e90cd0e960d8b62": // hook pre-compact
			return i99034c43a01259209e90cd0e960d8b62(call.args, call.ctx);
		case "u4b6fd1a099e95a01bc8ec5f378f62a6f": // hook session-start
			return i4b6fd1a099e95a01bc8ec5f378f62a6f(call.args, call.ctx);
		case "u0ab309f26cd2582abcdf193068c4d50d": // hook session-key
			return i0ab309f26cd2582abcdf193068c4d50d(call.args, call.ctx);
		case "u5654e2a8d14959f7a4a9a5ea19150cdf": // hook user-prompt
			return i5654e2a8d14959f7a4a9a5ea19150cdf(call.args, call.ctx);
		case "u29b4f47516465479b69a5e827fe3249c": // hook stop
			return i29b4f47516465479b69a5e827fe3249c(call.args, call.ctx);
		case "u8403b1577b9759d08b6090986e653347": // hook install [--local] [--nosedive <command>]
			return i8403b1577b9759d08b6090986e653347(call.args, call.ctx);
		default:
			throw new Error(`hook has no impl for ${call.usage}`);
	}
}
