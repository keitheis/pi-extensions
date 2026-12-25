import { type Memory, type Scope, type Store, summary } from "./store.ts";

export function context(prompt: string, explicit: Scope, cwd: string) {
	const hints: Scope = { repo: cwd };
	for (const [, key, value] of prompt.matchAll(/\b(project|phase|taskId|repo)[:=]\s*([\w./-]+)/g))
		hints[key as keyof Scope] = value;
	const scope: Scope = {};
	for (const [key, value] of Object.entries({ ...hints, ...explicit })) {
		try {
			scope[key as keyof Scope] = summary(value, 180);
		} catch {}
	}
	return scope;
}
export function recall(store: Store, scope: Scope, prompt: string) {
	const words = prompt.toLowerCase().match(/[\p{L}\d-]{2,}/gu) ?? [];
	function rank(m: Memory) {
		return (
			words.filter((w) => m.content.toLowerCase().includes(w)).length * 10 +
			Number(m.verification === "owner") * 2 +
			m.refs.length
		);
	}
	const rows = store.search("").filter((m) => Object.entries(m.scope).every(([k, v]) => scope[k as keyof Scope] === v));
	const core = (m: Memory) =>
		!Object.keys(m.scope).length && ["preference", "lesson", "strategy", "decision"].includes(m.kind);
	const selected: Memory[] = [];
	for (const [primary, limit, max] of [
		[true, 6000, Infinity],
		[false, 3600, 5],
	] as const) {
		let size = 0,
			count = 0;
		for (const m of rows.filter((m) => core(m) === primary).sort((a, b) => rank(b) - rank(a))) {
			const n = Buffer.byteLength(JSON.stringify(m));
			if (size + n > limit) continue;
			selected.push(m);
			size += n;
			if (++count === max) break;
		}
	}
	return selected;
}
