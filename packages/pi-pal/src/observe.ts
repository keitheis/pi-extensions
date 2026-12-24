import { existsSync } from "node:fs";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { Binding, Registry } from "./backend.ts";
import { PalError } from "./error.ts";
import { hc } from "./hc.ts";
import { receiver } from "./receiver.ts";
import { continueTask, recoveryMode } from "./recovery.ts";
import { registry } from "./registry.ts";
import { loadSqlite, openStore, type Store } from "./store.ts";

export function observe(pi: ExtensionAPI) {
	let store: Store | undefined;
	let pal: Registry | undefined;
	let inbox: ReturnType<typeof receiver> | undefined;
	let continuation: NodeJS.Timeout | undefined;
	let timer: NodeJS.Timeout | undefined;
	let binding: Binding | undefined;
	let disabled = true;
	let startedAt: number;
	async function passive(ctx: ExtensionContext, action: () => Promise<void>) {
		if (disabled) return;
		try {
			await action();
		} catch (error) {
			if (binding && error instanceof PalError && error.code === "BUSY") {
				ctx.ui.notify("Pi Agent Link busy: missed update; inbox check will retry", "warning");
				return;
			}
			disabled = true;
			ctx.ui.notify(`Pi Agent Link disabled: ${error}`, "warning");
		}
	}
	async function connect(ctx: ExtensionContext) {
		if (binding) return;
		const address = process.env.HC_TERMINAL_ID;
		const sessionFile = ctx.sessionManager?.getSessionFile();
		if (!address || !sessionFile || !existsSync(sessionFile)) return;
		store ??= await openStore(getAgentDir());
		const runtime = () => ({
			model: `${ctx.model?.provider}/${ctx.model?.id}`,
			thinking: pi.getThinkingLevel(),
			cwd: ctx.cwd,
		});
		pal ??= registry(store, hc, process.env.PI_PAL_INTENT ? runtime() : undefined);
		binding = await pal.bind({ sessionId: ctx.sessionManager.getSessionId(), sessionFile, startedAt }, address);
		const { mode, through } = recoveryMode(store, ctx.sessionManager.getSessionId());
		inbox = receiver(store, binding, pi, ctx, mode, through);
		if (mode === "continue") {
			const active = store,
				bound = binding;
			continuation = setTimeout(() => {
				if (disabled) return;
				void continueTask(
					active,
					hc,
					bound,
					runtime,
					(prompt) => pi.sendUserMessage(prompt),
					() =>
						active === store &&
						bound === binding &&
						!disabled &&
						ctx.isIdle() &&
						ctx.sessionManager.getSessionFile() === sessionFile,
				).catch(() => {
					if (active === store)
						ctx.ui.notify("Pi Agent Link: continuation not confirmed; check task status", "warning");
				});
			}, 0);
		}
		timer = setInterval(() => void passive(ctx, async () => inbox?.scan()), 15000);
		timer.unref();
		inbox.scan(false);
	}
	pi.on("session_start", async (_event, ctx) => {
		disabled = false;
		startedAt = Date.now();
		await passive(ctx, async () => {
			await loadSqlite();
			await connect(ctx);
		});
	});
	pi.on("turn_start", async (_event, ctx) => passive(ctx, async () => inbox?.turnStart()));
	pi.on("turn_end", async (event, ctx) => {
		await passive(ctx, async () => {
			await connect(ctx);
			inbox?.turnEnd(event.messageEntryId, event.outcome);
			if (pal && binding)
				await pal.recordTurn(binding, {
					entryId: event.messageEntryId,
					timestamp: event.message.timestamp,
					outcome: event.outcome,
				});
		});
	});
	pi.on("agent_end", async (_event, ctx) => passive(ctx, () => connect(ctx)));
	pi.on("agent_settled", async (event, ctx) =>
		passive(ctx, async () => {
			await connect(ctx);
			inbox?.settled(event.aborted);
		}),
	);
	pi.on("session_shutdown", async (event, ctx) => {
		try {
			const current = pal;
			const bound = binding;
			if (event.reason !== "reload" && current && bound) await current.unbind(bound);
		} catch (error) {
			ctx.ui.notify(`Pi Agent Link shutdown: ${error}`, "warning");
		} finally {
			disabled = true;
			clearTimeout(continuation);
			clearInterval(timer);
			inbox = undefined;
			store?.close();
			store = undefined;
			pal = undefined;
			binding = undefined;
		}
	});
}
