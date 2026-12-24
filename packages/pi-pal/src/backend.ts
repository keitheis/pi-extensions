export interface Terminal {
	address: string;
	created: number;
	pid: number;
	parent?: string;
	piSession?: string | null;
	state: "live" | "finished";
}

export interface Binding {
	agentId: string;
	generation: number;
}
export interface Session {
	sessionId: string;
	sessionFile: string;
	startedAt?: number;
}
export interface Turn {
	entryId: string;
	timestamp: number;
	outcome: "completed" | "error" | "aborted";
}
export interface Registry {
	bind(session: Session, address: string): Promise<Binding>;
	inspectBinding(
		agentId: string,
	): Promise<Binding & { parentId: string | null; address: string; state: Terminal["state"] | "unknown" }>;
	recordTurn(binding: Binding, turn: Turn): Promise<void>;
	unbind(binding: Binding): Promise<void>;
}
export interface Backend {
	inspect(address: string): Promise<Terminal | undefined>;
	list(): Promise<Terminal[]>;
}
