import type { ActionCall } from "nosedive-core";
import { i99034c43a01259209e90cd0e960d8b62 } from "./i99034c43a01259209e90cd0e960d8b62.ts";
import { i4b6fd1a099e95a01bc8ec5f378f62a6f } from "./i4b6fd1a099e95a01bc8ec5f378f62a6f.ts";
import { i5654e2a8d14959f7a4a9a5ea19150cdf } from "./i5654e2a8d14959f7a4a9a5ea19150cdf.ts";
import { i29b4f47516465479b69a5e827fe3249c } from "./i29b4f47516465479b69a5e827fe3249c.ts";
import { i7f627194e8615bbabdf9ee13e5a3ae00 } from "./i7f627194e8615bbabdf9ee13e5a3ae00.ts";
import { i98939627a9d3510eaa05d3958a7e159c } from "./i98939627a9d3510eaa05d3958a7e159c.ts";
import { i4a58b1c47088512db0c025dde9c75953 } from "./i4a58b1c47088512db0c025dde9c75953.ts";
import { id52da67c0f695f6eb9c2b9cf7d231efb } from "./id52da67c0f695f6eb9c2b9cf7d231efb.ts";
import { i1637f2cc25a05681a93035eb5b4320fb } from "./i1637f2cc25a05681a93035eb5b4320fb.ts";
import { i8403b1577b9759d08b6090986e653347 } from "./i8403b1577b9759d08b6090986e653347.ts";
import { i7c9097d21a475ad0a07ff678f9977ba5 } from "./i7c9097d21a475ad0a07ff678f9977ba5.ts";

export async function i01a25c056dbf7777986adb86da4c5a1e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u99034c43a01259209e90cd0e960d8b62": // hook pre-compact
			return i99034c43a01259209e90cd0e960d8b62(call.args, call.ctx);
		case "u4b6fd1a099e95a01bc8ec5f378f62a6f": // hook session-start
			return i4b6fd1a099e95a01bc8ec5f378f62a6f(call.args, call.ctx);
		case "u5654e2a8d14959f7a4a9a5ea19150cdf": // hook user-prompt
			return i5654e2a8d14959f7a4a9a5ea19150cdf(call.args, call.ctx);
		case "u29b4f47516465479b69a5e827fe3249c": // hook stop
			return i29b4f47516465479b69a5e827fe3249c(call.args, call.ctx);
		case "u7f627194e8615bbabdf9ee13e5a3ae00": // hook agent-start
			return i7f627194e8615bbabdf9ee13e5a3ae00(call.args, call.ctx);
		case "u98939627a9d3510eaa05d3958a7e159c": // hook agent-brief
			return i98939627a9d3510eaa05d3958a7e159c(call.args, call.ctx);
		case "u4a58b1c47088512db0c025dde9c75953": // hook agent-stop
			return i4a58b1c47088512db0c025dde9c75953(call.args, call.ctx);
		case "ud52da67c0f695f6eb9c2b9cf7d231efb": // hook permission
			return id52da67c0f695f6eb9c2b9cf7d231efb(call.args, call.ctx);
		case "u1637f2cc25a05681a93035eb5b4320fb": // hook katy-only [--for <command>]
			return i1637f2cc25a05681a93035eb5b4320fb(call.args, call.ctx);
		case "u8403b1577b9759d08b6090986e653347": // hook install [--local] [--nosedive <command>]
			return i8403b1577b9759d08b6090986e653347(call.args, call.ctx);
		case "u7c9097d21a475ad0a07ff678f9977ba5": // hook install --automode [--dry-run]
			return i7c9097d21a475ad0a07ff678f9977ba5(call.args, call.ctx);
		default:
			throw new Error(`hook has no impl for ${call.usage}`);
	}
}
