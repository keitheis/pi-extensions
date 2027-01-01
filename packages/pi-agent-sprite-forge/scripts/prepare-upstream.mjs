import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = "https://github.com/0x0funky/agent-sprite-forge.git";
const commit = "e751e86cf5dfb49845c9dc6c21ac4e26e4e11c95";
const notices = {
	LICENSE: "d63ddc781bf0d15753fe0ba22c7cd5828dabb7776465ea4d4939558d4909b0fa",
	"THIRD_PARTY_NOTICES.md": "adbef1e1d4a86f8c420bf129ebbe16acc83a13c38a34a110c51a670a5be1715f",
};
const paths = ["skills", "shared", "requirements.txt", "requirements-codeart.txt", ...Object.keys(notices)];

const cwd = mkdtempSync(join(tmpdir(), "pi-agent-sprite-forge-"));
const git = (...args) => execFileSync("git", args, { cwd, stdio: "inherit" });
try {
	git("init", "--quiet");
	const { version } = JSON.parse(readFileSync("package.json", "utf8"));
	git("fetch", "--quiet", "--depth=1", repo, `refs/tags/v${version}`);
	const resolved = execFileSync("git", ["rev-parse", "FETCH_HEAD^{commit}"], { cwd, encoding: "utf8" }).trim();
	if (resolved !== commit) throw new Error(`Upstream v${version} resolves to ${resolved}, expected ${commit}`);
	git("-c", "core.autocrlf=false", "checkout", commit, "--", "plugin.json", ...paths);
	const plugin = JSON.parse(readFileSync(join(cwd, "plugin.json"), "utf8"));
	if (plugin.version !== version)
		throw new Error(`Upstream plugin version ${plugin.version} does not match ${version}`);

	for (const [file, expected] of Object.entries(notices)) {
		const hash = createHash("sha256")
			.update(readFileSync(join(cwd, file)))
			.digest("hex");
		if (hash !== expected) throw new Error(`Review upstream ${file} before packaging: SHA-256 ${hash}`);
	}

	rmSync("upstream", { recursive: true, force: true });
	for (const path of paths) cpSync(join(cwd, path), join("upstream", path), { recursive: true });
} finally {
	rmSync(cwd, { recursive: true, force: true });
}
