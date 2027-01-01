import { existsSync } from "node:fs";
import { debuglog } from "node:util";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { Binding, Registry } from "./backend.ts";
import { PalError } from "./error.ts";
import { hc } from "./hc.ts";
import { receiver } from "./receiver.ts";
import { continueTask, recoveryMode } from "./recovery.ts";
import { registry } from "./registry.ts";
import { loadSqlite, openStore, type Store } from "./store.ts";
import { watch } from "./watch.ts";

const debug = debuglog("pi-pal");

export function observe(pi: ExtensionAPI) {
	let store: Store | undefined;
	let pal: Registry | undefined;
	let inbox: ReturnType<typeof receiver> | undefined;
	let watcher: ReturnType<typeof watch> | undefined;
	let connecting: Promise<void> | undefined;
	let ticking = false;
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
				debug("Pi Agent Link busy: missed update; inbox check will retry");
				return;
			}
			disabled = true;
			ctx.ui.notify(`Pi Agent Link disabled: ${error}`, "warning");
		}
	}
	function connect(ctx: ExtensionContext) {
		if (inbox) return;
		connecting ??= attach(ctx).finally(() => {
			connecting = undefined;
		});
		return connecting;
	}
	async function attach(ctx: ExtensionContext) {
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
		binding ??= await pal.bind({ sessionId: ctx.sessionManager.getSessionId(), sessionFile, startedAt }, address);
		await hc.label(address, ctx.sessionManager.getSessionId()).catch(() => {
			ctx.ui.notify("Pi Agent Link: cannot label this terminal; the pi-pal CLI may refuse it", "warning");
		});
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
		watcher = watch(store, binding, hc, pi, ctx);
		timer = setInterval(() => {
			if (ticking) return;
			ticking = true;
			void passive(ctx, async () => {
				inbox?.scan();
				await watcher?.tick();
			}).finally(() => {
				ticking = false;
			});
		}, 15000);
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
	pi.on("turn_start", async (_event, ctx) => {
		watcher?.turnStart();
		await passive(ctx, async () => inbox?.turnStart());
	});
	pi.on("message_start", async (event, ctx) => {
		watcher?.activity();
		if (!inbox && event.message.role === "assistant") await passive(ctx, async () => connect(ctx));
	});
	pi.on("message_update", () => watcher?.activity());
	pi.on("message_end", (event) => watcher?.activity(event.message.role === "assistant"));
	pi.on("tool_execution_start", (event) => watcher?.toolStart(event.toolCallId, event.toolName));
	pi.on("tool_execution_end", (event) => watcher?.toolEnd(event.toolCallId));
	pi.on("ui_prompt_start", () => watcher?.prompting(true));
	pi.on("ui_prompt_end", () => watcher?.prompting(false));
	pi.on("input", (event) => {
		if (event.source !== "extension") watcher?.userInput();
	});
	pi.on("turn_end", async (event, ctx) => {
		await passive(ctx, async () => {
			await connect(ctx);
			watcher?.turnEnd(event.outcome, event.message.role === "assistant" ? event.message.errorMessage : undefined);
			inbox?.turnEnd(event.messageEntryId, event.outcome);
			if (pal && binding)
				await pal.recordTurn(binding, {
					entryId: event.messageEntryId,
					timestamp: event.message.timestamp,
					outcome: event.outcome,
				});
		});
	});
	pi.on("agent_end", async (_event, ctx) => passive(ctx, async () => connect(ctx)));
	pi.on("agent_settled", async (event, ctx) =>
		passive(ctx, async () => {
			await connect(ctx);
			watcher?.settled(event.aborted);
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
			watcher = undefined;
			store?.close();
			store = undefined;
			pal = undefined;
			binding = undefined;
		}
	});
}
