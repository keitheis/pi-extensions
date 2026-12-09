# Pi Extensions

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Independently installable extensions, published under the `@keitheis` npm scope, for the [Pi Coding Agent](https://pi.dev). Install only what you need.

## Getting Started

Install permanently:

```bash
pi install npm:@keitheis/pi-show-timestamp
```

Try without adding it permanently:

```bash
pi -e npm:@keitheis/pi-show-timestamp
```

> [!IMPORTANT]
> Pi extensions run with your full user permissions. Review an extension before installing it from any third party.

## Extensions

| Package                                             | Use it for                                                                                                                 | Install                                      |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| [`pi-show-timestamp`](./packages/pi-show-timestamp) | Show minute timestamps after prompts, agent turns, and tool runs in the transcript. Toggle with `/show-timestamp on\|off`. | `pi install npm:@keitheis/pi-show-timestamp` |

![pi-show-timestamp: dim minute timestamps after a tool's Took line, an agent reply, and a prompt](./assets/pi-show-timestamp/preview.png)

## Advanced Setup

<details>
<summary>Install this repository directly from GitHub</summary>

Install the whole repository as one Pi package (enables every extension under `packages/`):

```bash
pi install git:github.com/keitheis/pi-extensions
```

To load only selected extensions, replace the package entry in `~/.pi/agent/settings.json` with a filtered one:

```json
{
	"packages": [
		{
			"source": "git:github.com/keitheis/pi-extensions",
			"extensions": ["packages/pi-show-timestamp/src/index.ts"]
		}
	]
}
```

Run `/reload` or restart Pi after changing the filter. Update later with `pi update --extensions`.

</details>

## Local Development

Use Node.js from [`.node-version`](./.node-version), then from the repository root:

```bash
npm install
npm run check
```

Load a local package without an installed copy interfering:

```bash
pi --no-extensions -e ./packages/pi-show-timestamp
```

## Releasing

Packages version independently. Bump the package version and its `CHANGELOG.md`, then:

```bash
npm publish --workspace @keitheis/pi-show-timestamp --access public
```

The `pi-package` keyword in each package makes it discoverable on [pi.dev/packages](https://pi.dev/packages).

## Repository Structure

```text
packages/<name>/   One extension per package: package.json, README.md, LICENSE, CHANGELOG.md, src/index.ts
assets/<name>/     Screenshots for READMEs and the pi.dev gallery (kept out of npm tarballs)
```

## License

MIT. See [`LICENSE`](./LICENSE).

## Acknowledgements

- [Pi](https://github.com/earendil-works/pi) by Earendil Works, the agent these extensions build on.
- [narumiruna/pi-extensions](https://github.com/narumiruna/pi-extensions), the model for this repo's layout.
