import { existsSync } from "node:fs";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Binding, openPal } from "./api.ts";
import { loadSqlite } from "./store.ts";

export function observe(pi: ExtensionAPI) {
	let pal: Awaited<ReturnType<typeof openPal>> | undefined;
	let binding: Binding | undefined;
	let disabled = true;
	let startedAt: number;
	async function passive(ctx: ExtensionContext, action: () => Promise<void>) {
		if (disabled) return;
		try {
			await action();
		} catch (error) {
			disabled = true;
			ctx.ui.notify(`Pi Agent Link disabled: ${error}`, "warning");
		}
	}
	async function connect(ctx: ExtensionContext) {
		if (binding) return;
		const address = process.env.HC_TERMINAL_ID;
		const sessionFile = ctx.sessionManager?.getSessionFile();
		if (!address || !sessionFile || !existsSync(sessionFile)) return;
		pal ??= await openPal({ profileDir: getAgentDir() });
		binding = await pal.bind({ sessionId: ctx.sessionManager.getSessionId(), sessionFile, startedAt }, address);
	}
	pi.on("session_start", async (_event, ctx) => {
		disabled = false;
		startedAt = Date.now();
		await passive(ctx, async () => {
			await loadSqlite();
			await connect(ctx);
		});
	});
	pi.on("turn_end", async (event, ctx) => {
		await passive(ctx, async () => {
			await connect(ctx);
			if (pal && binding)
				await pal.recordTurn(binding, {
					entryId: event.messageEntryId,
					timestamp: event.message.timestamp,
					outcome: event.outcome,
				});
		});
	});
	pi.on("agent_end", async (_event, ctx) => passive(ctx, () => connect(ctx)));
	pi.on("agent_settled", async (_event, ctx) => passive(ctx, () => connect(ctx)));
	pi.on("session_shutdown", async (event, ctx) => {
		try {
			const current = pal;
			const bound = binding;
			if (event.reason !== "reload" && current && bound) await current.unbind(bound);
		} catch (error) {
			ctx.ui.notify(`Pi Agent Link shutdown: ${error}`, "warning");
		} finally {
			disabled = true;
			pal?.close();
			pal = undefined;
			binding = undefined;
		}
	});
}
