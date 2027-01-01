# @keitheis/pi-agent-sprite-forge

An unofficial Pi package of [Agent Sprite Forge](https://github.com/0x0funky/agent-sprite-forge) by 0x0funky. It provides five skills, not an extension.

```sh
pi install npm:@keitheis/pi-agent-sprite-forge
```

Restart Pi or run `/reload`, then try:

```text
/skill:generate2dsprite Plan a four-frame walk cycle for a tiny forest robot.
```

Use `generate2dmap` for maps, `generate2dmedia` to choose an art workflow, `video2dsprite` for motion, and `codeart2d` for code-drawn assets.

## Runtime setup

Installation does not run pip or configure image or video providers. For the Python tools, activate a virtual environment, replace the path below with the installed package directory, and start Pi in that environment:

```sh
forge=/path/to/pi-agent-sprite-forge/upstream
python -m pip install -r "$forge/requirements.txt"
# Optional: SVG rasterization for codeart2d
python -m pip install -r "$forge/requirements-codeart.txt"
```

Some workflows also need external tools such as FFmpeg or Blender. See the [upstream setup guide](https://github.com/0x0funky/agent-sprite-forge#readme).

## Packaging and attribution

The Git checkout contains only the wrapper. Run `npm pack -w @keitheis/pi-agent-sprite-forge` from the repository root with Git and network access. The prepack script fetches the pinned commit, checks both notice files, and stages the skills and supporting files. Postpack removes the generated directory. The npm version must match the upstream release tag and `plugin.json`. To upgrade, sync the package and lockfile versions to the upstream release, review the changes and notices, and update the pinned commit and any changed SHA-256 values in `scripts/prepare-upstream.mjs`. Use a `none` changeset to avoid a second version bump.

Agent Sprite Forge is copyright (c) 2026 0x0funky, MIT licensed. The npm package includes the original `upstream/LICENSE` and `upstream/THIRD_PARTY_NOTICES.md`. The wrapper has its own MIT license. This distribution is not affiliated with or endorsed by upstream.
