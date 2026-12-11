# Git

In the header of a repository Task or Section, open the Git logo button.
Choose **Compare** or **Log** to inspect the repository.

![Git Compare between two refs, with one file's diff](../assets/screenshots/git-compare-light-desktop.webp#only-light)
![Git Compare between two refs, with one file's diff](../assets/screenshots/git-compare-dark-desktop.webp#only-dark)

## Compare

**Compare** shows the files that differ between any two refs, a **Base** and a
**Head**, and the diff of each file. Neither ref has to be the Task's current
branch. Choose them at the top of the file list, the Base first. An image's
change shows as **Visual**, as in
[Changes](changes.md#read-a-file); for an SVG, the top of the file switches
between **Diff** and **Visual**.

## Log

**Log** lists the commits of the current branch, a page at a time. Open a
commit to see its changed files and their diffs, images as **Visual** as in
Compare; **Back to log** returns to the list.

The refresh button in **Log**, **Fetch remote**, updates the remote-tracking
copy of the default branch, so you can see how far your branch is ahead of or
behind it. Caffold never fetches on its own.

## What Git does not do

Caffold does not stage, commit, check out, merge, rebase, reset, stash, or
push. Ask the Task's agent to do it, or use your own Git tools; the views here
show the result.
