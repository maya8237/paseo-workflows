# Release process

Use semantic versions without a prefix for Git tags, starting with `0.0.1`. Update `package.json`, its lockfile, and `CHANGELOG.md` together. Run `npm ci --ignore-scripts`, `npm run check`, `npm audit`, and `npm pack --dry-run --ignore-scripts`. Check the Linux, macOS, and Windows CI matrix for the commit.

Test a clean install in a separate Paseo daemon using `paseo plugin install github:maya8237/paseo-workflows --ref <version-tag>`. Test enable, disable, reload, and remove there. On an existing test installation, check updates with `paseo plugin update paseo-workflows --check`. Verify the editor at desktop and compact widths and in light and dark mode. Refresh the English screenshots and overview when behavior changes.

Tag the tested commit and push the tag to GitHub. For an official Paseo listing or update, submit the tagged GitHub source using the Paseo registry form after the repository owner approves. Paseo reviews and pins a specific commit.

- [GitHub issues](https://github.com/maya8237/paseo-workflows/issues)
- [Paseo publishing guide](https://paseo.sh/docs/plugins/publishing)
- [Paseo registry review policy](https://github.com/getpaseo/plugins/blob/main/REVIEW.md)
