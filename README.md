# Pi Extensions

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Independently installable extensions, published under the `@keitheis` npm scope, for the [Pi Coding Agent](https://pi.dev). Install only what you need.

## Getting Started

Install permanently:

```bash
pi install npm:@keitheis/pi-hc-note
```

Try without adding it permanently:

```bash
pi -e npm:@keitheis/pi-hc-note
```

> [!IMPORTANT]
> Pi extensions run with your full user permissions. Review an extension before installing it from any third party.

## Extensions

| Package                                                     | Use it for                                                                                                                                                         | Install                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| [`pi-agent-sprite-forge`](./packages/pi-agent-sprite-forge) | Load five Agent Sprite Forge skills for 2D sprites, maps, and animations (npm only).                                                                               | `pi install npm:@keitheis/pi-agent-sprite-forge` |
| [`pi-ask-once`](./packages/pi-ask-once)                     | See all questions together. Pick options, paste numbered answers, or mix both in one reply.                                                                        | `pi install npm:@keitheis/pi-ask-once`           |
| [`pi-hc-note`](./packages/pi-hc-note)                       | Show `<hc>` notes from hc terminals as a readable block, with the report path, `See:` command and open decisions on their own lines.                               | `pi install npm:@keitheis/pi-hc-note`            |
| [`pi-pal`](./packages/pi-pal)                               | Assign tasks to Pi workers in Herdr Core terminals and read their reports even after restarting Pi. Assigned work continues by itself after API errors and stalls. | `pi install npm:@keitheis/pi-pal`                |
| [`pi-role-memory`](./packages/pi-role-memory)               | Keep source-linked experience separately for each Pi role and profile.                                                                                             | `pi install npm:@keitheis/pi-role-memory`        |
| [`pi-show-timestamp`](./packages/pi-show-timestamp)         | Show minute timestamps after prompts, agent turns, and tool runs in the transcript. Toggle with `/show-timestamp on\|off`.                                         | `pi install npm:@keitheis/pi-show-timestamp`     |

![pi-show-timestamp: dim minute timestamps after a tool's Took line, an agent reply, and a prompt](./assets/pi-show-timestamp/preview.png)

## Advanced Setup

<details>
<summary>Install this repository directly from GitHub</summary>

Install all extensions as one Pi package (the skills-only `pi-agent-sprite-forge` requires a separate npm install):

```bash
pi install git:github.com/keitheis/pi-extensions
```

To load only selected extensions, replace the package entry in `~/.pi/agent/settings.json` with a filtered one:

```json
{
	"packages": [
		{
			"source": "git:github.com/keitheis/pi-extensions",
			"extensions": ["packages/pi-hc-note/src/index.ts"]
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
pi --no-extensions -e ./packages/pi-hc-note
```

## Releasing

Packages version independently with [Changesets](https://changesets.dev).

1. With each user-visible change, run `npm run changeset`, pick the packages and bump type, and commit the generated `.changeset/*.md` file.
2. On `main`, the Release workflow opens a "version packages" pull request that bumps versions and updates each `CHANGELOG.md`.
3. Merging that pull request publishes to npm with provenance through trusted publishing, then pushes a tag and creates a GitHub release for each package.

A new package must be published once by hand before npm lets you configure its trusted publisher.

The `pi-package` keyword in each package makes it discoverable on [pi.dev/packages](https://pi.dev/packages).

## Repository Structure

```text
packages/<name>/   One Pi package per directory (extensions use src/index.ts; skills use pi.skills)
assets/<name>/     Screenshots for READMEs and the pi.dev gallery (kept out of npm tarballs)
```

## License

MIT. See [`LICENSE`](./LICENSE).

## Acknowledgements

- [Pi](https://github.com/earendil-works/pi) by Earendil Works, the agent these extensions build on.
- [narumiruna/pi-extensions](https://github.com/narumiruna/pi-extensions), the model for this repo's layout.
