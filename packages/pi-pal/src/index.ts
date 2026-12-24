import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadSqlite } from "./store.ts";
export default function pal(pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		try {
			await loadSqlite();
		} catch (error) {
			ctx.ui.notify(`Pi Agent Link disabled: ${error}`, "warning");
		}
	});
}
