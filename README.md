# paseo-plugins

Open-source plugins for [Paseo](https://paseo.sh).

## Plugins

| Plugin | Description |
| --- | --- |
| [`plugins/default-profile`](plugins/default-profile) | Apply a global default Agent Profile across all projects and switch profiles from the composer. |

## Install

Install a plugin straight from this repository:

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/default-profile
```

## Local development

```sh
git clone https://github.com/orangekame3/paseo-plugins.git
cd paseo-plugins/plugins/default-profile
npm install
paseo plugin install .
npm run typecheck
npm test
paseo plugin reload default-profile
```

Each plugin lives in its own directory under `plugins/` with its own `package.json`, `paseo-plugin.json`, and `OVERVIEW.md`. Plugins ship with no runtime dependencies beyond the libraries Paseo provides.

## License

[MIT](LICENSE)
