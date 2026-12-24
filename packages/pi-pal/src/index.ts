import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { command } from "./command.ts";
import { observe } from "./observe.ts";

export default function extension(pi: ExtensionAPI) {
	observe(pi);
	pi.registerCommand("pal", {
		description: "Pi Agent Link tasks and inbox",
		async handler(input, ctx) {
			const args = input.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
			if (args.join("").replace(/\s/g, "") !== input.replace(/\s/g, "")) {
				ctx.ui.notify("Unmatched quote", "error");
				return;
			}
			const result = await command(
				args.map((arg) => arg.replace(/"([^"]*)"|'([^']*)'/g, "$1$2")),
				{ profileDir: getAgentDir(), sessionManager: ctx.sessionManager },
			);
			ctx.ui.notify(result.text, result.code ? "error" : "info");
		},
	});
}
