# Git UI

A JetBrains-style Git log and clickable file annotations for VS Code.

Git log view

![VSCode Git UI](https://github.com/ollyxar/vscode-git-ui/raw/master/demo/demo1.png)

Context menu

![VSCode Git UI](https://github.com/ollyxar/vscode-git-ui/raw/master/demo/demo2.png)

Annotations

![VSCode Git UI](https://github.com/ollyxar/vscode-git-ui/raw/master/demo/demo3.png)

## Git log

Open the **Git** tab in the bottom panel, next to Terminal.

- **Left:** local branches, remotes and tags. Click one to filter the log, right-click for its actions. The arrow at the top folds it into a narrow **Branches** stripe.
- **Centre:** the commit graph. Right-click a commit to create a patch (saved to a file or copied), or for checkout, new branch or tag, cherry-pick, revert and reset. Each branch or tag label on the commit has its own submenu.
- **Right:** changed files and commit details. Click a file to see its diff.

### Branch actions

Available in the sidebar and in the submenu of a labelled commit: checkout, new branch, checkout and rebase, compare, diff with the working tree, rebase, merge, pull into the current branch, update, push, rename and delete.

- A merged local branch is deleted right away, with a **Restore** button in the notification.
- An unmerged local branch, a tag or a remote branch is deleted only after you confirm.
- Pushing also asks first.

### Search

Search always runs over the whole history, not only over the commits already on screen.

| Control | Finds |
| --- | --- |
| Text or hash | Commit messages, or a commit by its hash |
| `Aa`, `.*` | Match case, regular expression |
| `</>` | Commits that added or removed the text in code |
| Branch, User, Date, Paths | Narrow the results. Paths accepts deleted files |

Right-click a result and choose **Show in Full Graph** to see it among its neighbours.

### Submodules and multiple repositories

Every repository VS Code has open, submodules included, is shown in one log ordered by date. Each has its own colour and name on the left. Click the coloured column to shrink it.

Use the **Paths** menu to choose which roots are shown. Actions always run in the repository of the commit or branch you clicked.

The list follows the Source Control view. VS Code opens up to 10 submodules by default, raise `git.detectSubmodulesLimit` if some are missing.

### Signatures

| Badge | Meaning |
| --- | --- |
| Green shield with a check | Verified, and you trust the key |
| Grey shield with a check | Valid signature, but the key is not marked as trusted |
| Grey shield with a question mark | Signed, but the key is missing or has expired |
| Red shield | Bad signature or revoked key |

Git checks signatures against the keys on your computer, not the ones on GitHub. Hover over a badge for the reason. To trust a colleague's key, or GitHub's own key for commits merged on its website:

```sh
curl https://github.com/web-flow.gpg | gpg --import
gpg --quick-lsign-key <fingerprint>
```

`gpg --list-keys --fingerprint` shows the fingerprint. For SSH signatures, set `gpg.ssh.allowedSignersFile` in Git. Press Refresh in the log afterwards.

## Annotations

1. Right-click a line number and choose **Annotate with Git Blame**. Newer lines have a stronger colour.
2. Click an author to open the diff of that commit.
3. In the diff, right-click a line number on the left side and annotate again, or use the button in the title bar to annotate both sides.
4. Click again to go one version earlier. Renamed files are followed.

**Annotate Previous Revision** in the same menu skips the diff and opens the earlier version directly.

On blank lines, right-click the line number and choose **Show Diff**: VS Code reports a click on an annotation there the same way as a click on the blank line itself.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `gitUi.annotations.openDiffOnClick` | `true` | Open the diff when an annotation is clicked |
| `gitUi.annotations.ignoreWhitespace` | `true` | Skip commits that only changed whitespace |

## Development

```sh
npm install
npm test
npm run package
```

