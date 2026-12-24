import { homedir } from "node:os";
import { join } from "node:path";
import { command } from "./command.ts";

export async function main(args: string[]): Promise<number> {
	const dir = process.env.PI_CODING_AGENT_DIR;
	const profileDir = !dir
		? join(homedir(), ".pi", "agent")
		: dir.startsWith("~/")
			? join(homedir(), dir.slice(2))
			: dir;
	const result = await command(args, { profileDir });
	if (result.code && !args.includes("--json")) console.error(result.text);
	else console.log(result.text);
	return result.code;
}
