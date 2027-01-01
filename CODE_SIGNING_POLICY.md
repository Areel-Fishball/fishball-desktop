# Code signing policy

**State:** the versions for Windows are not signed yet. They are marked as test versions. We mean to apply to SignPath Foundation; once it accepts the project,
this applies:

> Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

So Windows names SignPath Foundation as the publisher.

## Who does what

| Role | Who |
|---|---|
| Author: may change the source without a review | [Arrosam](https://github.com/Arrosam) |
| Reviewer: checks every change that comes from others | [Arrosam](https://github.com/Arrosam) |
| Approver: allows each single signing | [Arrosam](https://github.com/Arrosam) |

Everyone in this table uses multi-factor sign-in for GitHub and for SignPath.

## What is signed

- Only what `.github/workflows/release.yml` has built on GitHub's own machines from a commit in this repository: our program, its uninstaller and the installer.
- Each signing is approved by hand, after the tests have passed and the version was tried.
- Parts of other projects that come with the app, such as Electron's libraries, are not signed by us. Neither is what the app downloads from npm. The app checks each of
  those packages against a SHA-512 hash.
- The version for the Mac is signed with the author's own Apple Developer ID. The package for Linux is not signed.

## Privacy

The app has no telemetry, no advertising and no account of its own, and the project runs no server that it talks to. It sends data only to these:

- **npm** (registry.npmjs.org), by itself: at the first start, some seconds after each later start and once a day while it runs, to find and download Fishball. As with
  any download, npm sees your network address and which packages are asked for. Nothing about you or your work is sent. There is no switch for this yet.
  npm's [privacy policy](https://docs.npmjs.com/policies/privacy) applies.
- **GitHub** (github.com), by itself at the same times: to see whether there is a newer version of the app, which is downloaded only when you press the button. While you have Developer Options switched on, also to
  find and download test versions. GitHub sees your network address and which files are asked for.
  GitHub's [privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement) applies.
- **The model provider that you set up**: your messages, and what the assistant needs for its answer, such as files you let it read. That provider's policy applies.
- **What you add or ask for**: plugins, MCP servers, other DSH computers, and websites or commands that the assistant uses for you.

Conversations, settings and keys are kept on your computer. The app only reads the sessions of other coding agents. Removing the app leaves your data, see [README](README.md#remove-it).

## Report a problem

Open an issue in this repository. If a signed file does something that this page rules out, SignPath Foundation wants to know as well: see <https://signpath.org/>.
