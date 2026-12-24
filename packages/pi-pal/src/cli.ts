export function main(args: string[]): number {
	const help = "Usage: pi-pal [--help]\n\nPi Agent Link";
	if (args.length === 0 || (args.length === 1 && ["-h", "--help"].includes(args[0]))) {
		console.log(help);
		return 0;
	}
	console.error(help);
	return 2;
}
