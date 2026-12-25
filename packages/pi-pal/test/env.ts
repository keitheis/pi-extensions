import type { TestContext } from "node:test";

export function setTestEnv(t: TestContext, values: Record<string, string>) {
	for (const [key, value] of Object.entries(values)) {
		const previous = process.env[key];
		process.env[key] = value;
		t.after(() => {
			if (previous === undefined) delete process.env[key];
			else process.env[key] = previous;
		});
	}
}
