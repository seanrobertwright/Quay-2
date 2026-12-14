# Files section

The **Files section** is a card section in each project card of the Projects panel. It shows, as a
tree, the folders and files of the project's folder, or of the worktree the card's selected row
belongs to. Clicking a file opens it in VS Code. Quay never reads or shows a file's contents.

It is built from spec #1310 (P13 in `IDEAS.md`).

## Where it is

The Files section sits in the project card after the Worktrees section, when the project has
worktrees, and before the ticket lists.

- It starts folded at every launch. Click its header to unfold or fold it. Whether it is open is
  never saved.
- A folded section shows nothing and lists nothing.
- The header reads **Files** followed by the name of the folder it shows: the project's name, or
  the worktree's branch (its short commit hash when the worktree is detached). Hovering the name
  shows the folder's full path.
- While the section is open, its header has a **Refresh** button. See [Live updates](#live-updates).

## Which folder it shows

The section shows the folder of the card's selected row:

- When a worktree of the project is selected, or a terminal in one, it shows that worktree's
  folder.
- Otherwise it shows the project's own folder.

Each folder keeps its own expanded folders while Quay runs, so switching from the project to a
worktree and back restores the folders you had open in each. They are not saved between launches.

When a worktree is removed while its tree is shown, the section falls back to the project's
folder.

Quay lists only a folder that is a registered project's folder or a worktree that git lists for
one. Any other folder is refused.

## What the tree shows

A folder's contents are listed only when you expand it, so a large repository opens fast.

- Folders come first, then files and links, each sorted by name ignoring case.
- Dotfiles and dot-folders, such as `.github` and `.gitignore`, are listed.
- `.git` is never listed.
- A project folder with nothing in it reads "This folder is empty." An empty folder inside it
  shows nothing under it when expanded.
- A folder Quay can't read shows an error row in its place, "Couldn't read this folder:" and the
  reason, and the rest of the tree keeps working.

## Ignored entries are dimmed

Files and folders that git ignores, such as `node_modules`, `dist` or `.env`, are dimmed, not
hidden, so you can still reach them. Hovering one adds "(ignored by git)" to its path.

Quay asks git once for each page of a listing, in the folder shown, so nested `.gitignore` files,
`.git/info/exclude` and your global excludes file all count. A file git tracks is never dimmed.

Nothing is dimmed in a folder that isn't in a git repository, and nothing is dimmed when git can't
be run or doesn't answer within 10 seconds. The listing still shows.

## Links are never followed

A symbolic link or a junction is listed with a link marker, whose hover text reads "Symbolic link
or junction, not followed". Quay never follows one:

- A link to a folder doesn't expand, and Quay refuses any listing whose path passes through a
  link, so the tree can't leave the project.
- Links sort with files, not with folders.
- Clicking a link to a file opens that file in VS Code. A link to a folder doesn't open.

## Long folders

A folder lists 500 entries at a time. When there are more, its last row reads "Show 500 more
(*n* left)". Click it, or press Enter on it, to load the next page. While the page loads the row
reads "Loading…", and if it fails the row says why. If focus is still on that row when the page
arrives, it moves to the first entry the new page added.

Quay reads at most 10,000 entries of one folder, the first 10,000 the system returns, and sorts
those. A folder with more ends with the row "More than 10,000 entries. Open in VS Code to see them
all". Clicking it, or pressing Enter on it, opens the section's folder in VS Code.

When a folder is listed again, by a live update or by **Refresh**, it shows its first page again.

## Opening files and the row menu

Click a file, or press Enter on it, to open it in VS Code. It opens in the VS Code window for the
folder the section shows: the window that already has that folder open, or a new one. When that
folder holds a `.code-workspace` file, the window for that workspace is used instead. Clicking a
folder expands or collapses it and opens nothing.

Right-click any file, folder or link row for its menu. From the keyboard, press the Menu key or
Shift+F10 on the row. The menu has these items:

- **Reveal in Explorer** shows the entry in Explorer, selected in its folder.
- **Copy path** copies the entry's full path.
- **Copy relative path** copies its path inside the folder the section shows.

## Live updates

Expanded folders update on their own while files change, for example while an agent works in a
worktree.

- Quay watches the section's folder and each expanded folder you can see. Each folder is watched
  on its own, not with everything under it.
- A file or folder created, deleted or renamed in a watched folder lists that folder again, about
  300 ms after the last change, and at least once a second while changes keep coming. A change to
  a file's contents doesn't, since the tree doesn't show them.
- A folder git ignores, or one inside such a folder, is never watched, so expanding
  `node_modules` doesn't flood Quay with changes. Use **Refresh** to see it change.
- At most 64 folders are watched for each folder the section shows. An expanded folder past that
  limit, or one Quay couldn't watch, shows a "not live" marker: it may be out of date. When that
  happens to the section's own folder, a line above the tree reads "Not live: this folder may be
  out of date. Use Refresh to list it again."
- Collapsing a folder stops watching it and the folders open inside it, and expanding it again
  lists them afresh. Folding the section, switching it to another folder, and hiding or removing
  the project stop its watches too.

The **Refresh** button in the section's header lists the section's folder and every expanded
folder you can see again. The tree keeps showing the old rows until the new listing arrives.

## Keyboard and screen readers

The tree takes one tab stop in the panel.

| Key | What it does |
| --- | --- |
| ↓ and ↑ | Move to the next or previous row |
| → | Expand a folder, or move into an expanded one |
| ← | Collapse an expanded folder, or move to the row's folder |
| Home and End | Move to the first or last row |
| Letters | Move to the next entry whose name starts with what you typed; letters typed within half a second add to the search |
| Enter | Open a file or link, expand or collapse a folder, or run a "Show 500 more" or "More than 10,000 entries" row |
| Menu key or Shift+F10 | Open the row's menu |

The "Show 500 more", "Loading…" and error rows are rows of the tree, so you reach them with the
arrow keys too.

A screen reader announces each row's name and level, and a folder's expanded state. A link adds
", link", an ignored entry adds ", ignored by git", and an expanded folder that isn't kept up to
date adds ", not live". Links and files have no expanded state.
