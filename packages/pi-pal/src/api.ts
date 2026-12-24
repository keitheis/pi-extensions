import { openStore } from "./store.ts";

export { PalError } from "./error.ts";

export interface PalOptions {
	profileDir: string;
	backend?: unknown;
}

export async function openPal({ profileDir }: PalOptions): Promise<{ profileDir: string; close(): void }> {
	const store = await openStore(profileDir);
	return { profileDir: store.profileDir, close: store.close };
}
