export class PalError extends Error {
	readonly code: "SQLITE_UNAVAILABLE" | "STORAGE" | "BUSY" | "SCHEMA";
	constructor(code: PalError["code"], message: string, cause?: unknown) {
		super(message, { cause });
		this.code = code;
	}
}
