import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

function start(pid: number): string | undefined {
	try {
		if (process.platform === "linux") {
			const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
			const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
			// Field 22 follows the parenthesized command, which can itself contain spaces and ')'.
			const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
			if (boot && /^\d+$/.test(ticks)) return `${boot}:${ticks}`;
			return;
		}
		const value = execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
			env: { LC_ALL: "C", TZ: "UTC" },
			encoding: "utf8",
			timeout: 250,
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		if (/^\w{3} \w{3} +\d{1,2} \d\d:\d\d:\d\d \d{4}$/.test(value)) return value;
	} catch {
		return;
	}
}

let own: string | undefined;
export function ownStart() {
	own ??= start(process.pid);
	return own;
}

export function gone(pid: number, started?: unknown) {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH";
	}
	if (typeof started !== "string") return false;
	const current = pid === process.pid ? ownStart() : start(pid);
	return current !== undefined && current !== started;
}
