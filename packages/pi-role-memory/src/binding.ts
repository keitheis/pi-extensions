import { existsSync, readFileSync, realpathSync } from "node:fs";
import { validateRole } from "./store.ts";

export const tag = "pi-role-memory";
export type Binding = { session: string; profile: string; role: string };
type Entry = { type: string; customType?: string; data?: unknown };
export function binding(entries: Entry[], profile: string, session: string) {
	const records = entries.filter((e) => e.type === "custom" && e.customType === tag);
	if (!records.length) return;
	const first = records[0].data as Binding;
	if (
		records.some(({ data }) => {
			const b = data as Binding;
			return b.session !== session || b.profile !== realpathSync(profile) || b.role !== first.role;
		})
	)
		throw Error("Conflicting or inherited role binding; start a clean session");
	return validateRole(first.role);
}
export function persisted(file: string | undefined, profile: string, session: string) {
	if (!file || !existsSync(file)) return;
	const [header, ...entries] = readFileSync(file, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	if (header.type !== "session" || header.id !== session || header.parentSession) throw Error("Invalid session");
	return binding(entries, profile, session);
}
