# Paseo Workflows

Create and run coding workflows with Paseo agents. Start with **Default** to plan, implement, and check a change. Add **GitHub PR Repair** or **GitLab MR Repair** when you want a workflow to open a request and respond to CI failures.

## Install

Install the plugin on a Paseo 0.19 or newer daemon:

```sh
paseo plugin install github:maya8237/paseo-workflows
paseo plugin ls
```

In Paseo, open **Workflows** from the sidebar, choose **Default**, then start a run with a task and project. Git-based workflows need Git on the daemon; PR and MR workflows also need credentials for the selected provider.

## Docs and support

- [Plugin overview and setup](OVERVIEW.md)
- [Report a bug or request a feature](https://github.com/maya8237/paseo-workflows/issues)
- [Paseo plugin publishing guide](https://paseo.sh/docs/plugins/publishing)

## License

[MIT](LICENSE)
