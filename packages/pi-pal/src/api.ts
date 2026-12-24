import type { Backend, Registry } from "./backend.ts";
import { hc } from "./hc.ts";
import { registry } from "./registry.ts";
import { openStore } from "./store.ts";

export type { Backend, Binding, Registry, Session, Terminal, Turn } from "./backend.ts";
export { PalError } from "./error.ts";

export interface PalOptions {
	profileDir: string;
	backend?: Backend;
}

export async function openPal({
	profileDir,
	backend = hc,
}: PalOptions): Promise<Registry & { profileDir: string; close(): void }> {
	const store = await openStore(profileDir);
	return { profileDir: store.profileDir, close: store.close, ...registry(store, backend) };
}
