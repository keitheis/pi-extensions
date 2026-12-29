import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { command } from "./command.ts";
import { observe } from "./observe.ts";
import { customType } from "./receiver.ts";
import { reportRenderer } from "./report.ts";

export default function extension(pi: ExtensionAPI) {
	const bin = fileURLToPath(new URL("../bin", import.meta.url));
	const path = process.env.PATH?.split(delimiter) ?? [];
	if (!bin.includes(delimiter)) process.env.PATH = [bin, ...path.filter((dir) => dir !== bin)].join(delimiter);
	observe(pi);
	pi.registerMessageRenderer(customType, reportRenderer());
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
